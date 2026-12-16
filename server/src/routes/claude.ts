import { getSettings } from "../settings.ts";
import { isCodexTerminal } from "../claude/codexTerminal.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { agentTerminal } from "./agents.ts";
import { agentBin, agentLaunch, agentProvider, resumePicker } from "../workers/index.ts";
import { headless } from "../placement/headless.ts";
import { where } from "../placement/where.ts";
import { findOwner } from "../remote/work.ts";
import { findSession } from "../remote/sessions.ts";
import { acceptRule, dismissRule, suggestions } from "../allowRules.ts";
import { backups, createMemory, doctor, listFiles, memories, readBackup, readConfig, writeConfig } from "../claude/memory.ts";
import { getSession, projectsDir } from "../claude/sessions.ts";
import { getRun, listRuns } from "../claude/workflows.ts";
import { config } from "../config.ts";
import { allowedRoot, gitRoot, insideSaved } from "../files.ts";
import { type EpicRef, openLead } from "../lead.ts";
import { spawnTerm } from "../pty.ts";
import { claudeArgs, memberLaunch, promptFor, teamOf, templateFor, templateOf } from "../templates.ts";
import { statusesOf } from "../providers.ts";
import { workStarted } from "../ticketFlow.ts";
import { ask } from "../ask.ts";
import { refreshTerms, spawnRemote } from "../remote/terminals.ts";
import { requestApi } from "../remote/forward.ts";

export const claude = new Hono()
  .get("/files", async (c) => c.json(await listFiles()))
  .get("/file", async (c) => c.json(await readConfig(c.req.query("path")!)))
  .put("/file", async (c) => {
    const { path, content, mtime } = await c.req.json<{ path: string; content: string; mtime?: number }>();
    return c.json({ mtime: await writeConfig(path, content, mtime) });
  })
  .get("/backups", async (c) => c.json(await backups(c.req.query("path")!)))
  .get("/backups/:file", async (c) => c.text(await readBackup(c.req.param("file"))))
  .get("/memories", async (c) => c.json(await memories(join(projectsDir, c.req.query("project")!, "memory"))))
  .post("/memories", async (c) => {
    const body = await c.req.json<{ project: string; name: string; description: string; type: string; body: string; title?: string }>();
    return c.json({ path: await createMemory(join(projectsDir, body.project, "memory"), body) });
  })
  .get("/doctor", async (c) => c.json(await doctor()))
  // allow rules you keep approving at permission prompts, for Claude Code's settings
  .get("/rules", async (c) => {
    try {
      return c.json(await suggestions());
    } catch (e) {
      return c.json({ error: (e as Error).message }, 500);
    }
  })
  .post("/rules/accept", async (c) => {
    const { rule, where } = await c.req.json<{ rule?: string; where?: string }>();
    if (!rule || (where !== "user" && where !== "project")) return c.json({ error: "say which rule, and user or project" }, 400);
    try {
      return c.json(await acceptRule(rule, where));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  .post("/rules/dismiss", async (c) => {
    const { rule } = await c.req.json<{ rule?: string }>();
    if (!rule) return c.json({ error: "say which rule" }, 400);
    dismissRule(rule);
    return c.json({ ok: true });
  })
  // the kinds of work and each one's team, and which kind a ticket is, for setting it up
  .get("/kits", async (c) => {
    const key = c.req.query("ticket");
    const t = key ? (await statusesOf([key]).catch(() => []))[0] : undefined;
    const list = getSettings().templates;
    const matched = key ? templateFor({ summary: t?.summary, type: t?.type }) : undefined;
    return c.json({ matched: matched?.id, kinds: list.map((k) => ({ id: k.id, name: k.name, team: teamOf(k) })), fallback: teamOf(undefined) });
  })
  .get("/workflows", async (c) => c.json(await listRuns()))
  .get("/workflows/:id", async (c) => {
    const run = await getRun(c.req.param("id"));
    return run ? c.json(run) : c.notFound();
  })
  // Starts an interactive claude in a terminal, optionally resuming a session or with a first prompt
  // Starts an interactive claude in a terminal: resuming a given session, the resume picker, or a fresh one
  .post("/launch", async (c) => {
    const { cwd, resume, picker, prompt, title, ticket, node, kind, member } = await c.req.json<{ cwd?: string; resume?: string; picker?: boolean; prompt?: string; title?: string; ticket?: string; node?: string; kind?: string; member?: string }>();
    // an agent starting on a ticket moves it on in the tracker (and to you, when nobody has it)
    if (ticket && !resume) workStarted(ticket);

    // one of a kind's team for a ticket: its agent, model, plan mode and prompt, on whichever machine the folder is
    if (member && ticket && cwd) {
      const tpl = templateFor({}, kind);
      const team = teamOf(tpl);
      const m = team.terms.find((x) => x.id === member);
      if (!m) return c.json({ error: `No ${member} in that kind's team` }, 400);
      const t = (await statusesOf([ticket]).catch(() => []))[0];
      const go = memberLaunch(tpl, m, team.terms[0].id === m.id, { key: ticket, url: t?.url, summary: t?.summary });
      const opts = { cwd, command: go.command, args: go.args, title: title ?? (team.terms[0].id === m.id ? ticket : `${m.name} · ${ticket}`) };
      try {
        if (node && node !== "local") return c.json({ ...(await spawnRemote(node, opts)), planned: go.planned });
        const ok = (await allowedRoot(cwd)) || cwd === config.repo.path || insideSaved(cwd) || (await allowedRoot((await gitRoot(cwd)) ?? cwd));
        if (!ok) return c.json({ error: "cwd not allowed" }, 403);
        return c.json({ ...spawnTerm(opts), planned: go.planned });
      } catch (e) {
        return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 500);
      }
    }

    // on a node: the folder is that machine's, so it's the node that knows whether it exists
    if (node && node !== "local") {
      if (!cwd) return c.json({ error: "say which folder on that machine" }, 400);
      try {
        const go: { command: string; args: string[]; agent?: { name: string } } = picker ? resumePicker() : agentLaunch(prompt);
        return c.json(await spawnRemote(node, { cwd, command: go.command, args: go.args, title: title ?? (picker ? `${go.command} resume` : go.agent?.name.toLowerCase() ?? "claude") }));
      } catch (e) {
        return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 500);
      }
    }

    if (resume) {
      // claude only finds a session from the folder it ran in, so use the one we indexed
      await findSession(resume);
      const s = getSession(resume);
      // another coding agent opens in its own screen, on the machine it runs on
      if (s?.agent) {
        if (s.node) {
          // the node knows the agent's own id for the conversation; it opens the terminal and says which
          const res = await requestApi(s.node, { method: "POST", path: `/agents/sessions/${encodeURIComponent(resume)}/terminal`, headers: { "content-type": "application/json" }, body: "{}" });
          const body = JSON.parse(res.body || "{}");
          if (res.status !== 200) return c.json(body, res.status as 400);
          await refreshTerms(s.node);
          return c.json({ ...body, node: s.node });
        }
        // one opened in Codex's own terminal app goes back into it, by Codex's id for it
        const p = isCodexTerminal(resume) ? agentProvider("codex") : undefined;
        if (p?.terminal && s.cwd && existsSync(s.cwd)) return c.json(spawnTerm({ cwd: s.cwd, command: agentBin(p), args: p.terminal(resume), title: `${p.name} · ${s.title ?? resume.slice(0, 8)}`, session: resume }));
        const term = agentTerminal(resume);
        return term ? c.json(term) : c.json({ error: "This agent can't be opened in a terminal" }, 400);
      }
      // a prompt rides along as the first new message of the resumed session
      const args = ["--resume", resume, ...(prompt ? [prompt] : [])];
      // one that ran on a node resumes there, in the folder it ran in
      if (s?.node) {
        try {
          return c.json(await spawnRemote(s.node, { cwd: s.cwd, command: "claude", args, title: title ?? s.title ?? `resume ${resume.slice(0, 8)}`, session: resume }));
        } catch (e) {
          return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 500) as 500);
        }
      }
      if (!s?.cwd || !existsSync(s.cwd)) return c.json({ error: "session folder not found" }, 404);
      return c.json(spawnTerm({ cwd: s.cwd, command: "claude", args, title: title ?? s.title ?? `resume ${resume.slice(0, 8)}`, session: resume }));
    }

    const ok = cwd && ((await allowedRoot(cwd)) || cwd === config.repo.path || insideSaved(cwd) || (await allowedRoot((await gitRoot(cwd)) ?? cwd)));
    if (!ok) return c.json({ error: "cwd not allowed" }, 403);
    if (ticket && !picker) {
      // starting on a ticket: the kind of work its worktree was made as, or the one the ticket matches
      const t = (await statusesOf([ticket]).catch(() => []))[0];
      const tpl = templateOf(cwd) ?? templateFor({ summary: t?.summary, type: t?.type });
      const first = promptFor(tpl, { key: ticket, url: t?.url, summary: t?.summary }) ?? prompt;
      const go = agentLaunch(first, claudeArgs(tpl, first));
      return c.json(spawnTerm({ cwd, command: go.command, args: go.args, title: title ?? ticket }));
    }
    // the resume picker lists Claude Code's sessions; anything else opens the main agent
    const go: { command: string; args: string[]; agent?: { name: string } } = picker ? resumePicker() : agentLaunch(prompt);
    return c.json(spawnTerm({ cwd, command: go.command, args: go.args, title: title ?? (picker ? `${go.command} resume` : go.agent?.name.toLowerCase() ?? "claude") }));
  })
  // The lead: one long-running Claude per repo that plans with you and runs the work through cockpit's tools.
  // Opens its terminal when it's running, resumes it when it isn't, or starts one.
  // With an epic, the lead for that epic: its own session that starts from the epic and its tickets.
  .post("/lead", async (c) => {
    const body = await c.req.json<{ epic?: EpicRef }>().catch(() => ({}) as { epic?: EpicRef });
    const e = body.epic;
    if (e && !/^[A-Z][A-Z0-9]+-\d+$/.test(e.key ?? "")) return c.json({ error: "not a ticket key" }, 400);
    try {
      return c.json(openLead(e && { key: e.key, summary: e.summary?.slice(0, 200), url: /^https:\/\//.test(e.url ?? "") ? e.url : undefined }));
    } catch (e) {
      const err = e as Error & { status?: number };
      return c.json({ error: err.message }, (err.status ?? 500) as 400);
    }
  })
  // a question about your work, answered from cockpit's index; the job's output is the answer
  .post("/question", async (c) => {
    const { question } = await c.req.json<{ question?: string }>();
    if (!question?.trim() || question.length > 1000) return c.json({ error: "ask a question, up to 1000 characters" }, 400);
    return c.json(await ask(question.trim()));
  })
  // the quick answers' model, tried with a one-word question; how long it took comes back with the answer
  .post("/quick/test", async (c) => {
    if (!getSettings().quick.model) return c.json({ error: "name a model first" }, 400);
    const started = Date.now();
    try {
      const out = await new Promise<{ ok: boolean; output: string }>((done, fail) =>
        headless({ label: "quick answer test", prompt: "Reply with one word: ready", quick: true }, (j) => done({ ok: j.code === 0, output: j.output.trim() })).catch(fail),
      );
      return c.json({ ...out, ms: Date.now() - started });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 502);
    }
  })
  .post("/ask", async (c) => {
    const { cwd, prompt } = await c.req.json<{ cwd?: string; prompt: string }>();
    // in a folder of a node it runs there; otherwise wherever Settings → Machines puts claude -p
    const node = cwd ? await findOwner(cwd) : where("headless");
    try {
      return c.json(await headless({ label: "claude -p", prompt, cwd }, undefined, node));
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 502) as 502);
    }
  });
