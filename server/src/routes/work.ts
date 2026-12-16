import { noCodeKeys } from "../ticketKinds.ts";
import { Hono } from "hono";
import { listSessions } from "../claude/sessions.ts";
import { config } from "../config.ts";
import { db } from "../db.ts";
import { clearHeld, endFocus, focusState, startFocus } from "../focus.ts";
import { notify } from "../notify.ts";
import { fixPlan } from "../fix.ts";
import { activeSprint, canMove, moveTicket, statusConfig, ticketDetail, createOptions, releasedSet, createTicket, deploys, epicInfo, myPrs, myTickets, requestReview, reviewQueue, sprints, statusesOf, worktreeEpics } from "../providers.ts";
import type { Epic, NewTicket, TrackerTicket } from "@cockpit/shared";
import { buildPipeline, roadTickets, type PluginRoads } from "../pipeline.ts";
import { actPluginRoad, placedOn, pluginMachine, pluginTicketRoads } from "../plugins.ts";
import { getSettings } from "../settings.ts";
import { mainAgentName } from "../workers/index.ts";
import { refreshTerms } from "../remote/terminals.ts";
import type { RunOptionStarted } from "@cockpit/shared";
import { ticketOf } from "../util.ts";
import { getJob, listJobs, type Job } from "../jobs.ts";
import { dismissLesson, recompute, reviewLessons } from "../lessons.ts";
import { getReview, lastReview, listReviews, withoutReviewing, parsePr, pendingReview, prInfo, reopenReview, startReview } from "../reviews.ts";
import { codexReport, toolReport, usageAgents, usageReport } from "../usage.ts";
import { cleanupPlan, finished, type Candidate } from "../cleaner.ts";
import { archive, board, boardChanged } from "../board.ts";
import { badges, seen } from "../badges.ts";
import { setAutopilot } from "../autopilot.ts";
import { catchUp } from "../stacked.ts";
import { getCompare, sendCompare, startCompare } from "../cicompare.ts";
import { budgets, setBudget, ticketSpend } from "../budget.ts";
import { templateFor } from "../templates.ts";
import { weekly, weekStart } from "../weekly.ts";
import { addTheme, dismissTheme, recompute as recomputeRetro, retro } from "../retro.ts";
import { runVerify, sendFailure } from "../verify.ts";
import { previewOf, startPreview, stopPreview } from "../preview.ts";
import { cleanChecked, createWorktree, deleteChecked, link, listWorktrees, openInEditor, openRemote, refreshSizes, unlink } from "../worktrees.ts";
import { hostOf } from "../remote/machines.ts";
import { allWorktrees, findOwner, nodesUp, ownerOf, repoNode, requestWork, tracked } from "../remote/work.ts";

// the newest Claude session per ticket comes from the local index, no extra calls
function lastSessions() {
  const last = new Map<string, { id: string; status: string; updatedAt: number }>();
  for (const s of listSessions({ limit: 2000 })) {
    if (!s.ticket) continue;
    const seen = last.get(s.ticket);
    if (!seen || s.updatedAt > seen.updatedAt) last.set(s.ticket, { id: s.id, status: s.status, updatedAt: s.updatedAt });
  }
  return last;
}

// An open epic two or more of your open tickets share, with no worktree yet: its tickets are likely steps of one
// feature, so the Tickets screen groups them and offers the epic's worktree. Catch-all epics are usually archived
// or done, which leaves them out.
const OVER = /^(done|closed|archived|cancel)/i;
export function featureEpics(tickets: TrackerTicket[], taken: Map<string, string>): Epic[] {
  const by = new Map<string, TrackerTicket[]>();
  for (const t of tickets) {
    if (t.parentType !== "Epic" || !t.parent || taken.has(t.key) || finished(t)) continue;
    if (OVER.test(t.parentStatus ?? "") || releasedSet().has(t.parentStatus ?? "")) continue;
    by.set(t.parent, [...(by.get(t.parent) ?? []), t]);
  }
  return [...by.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => {
      const t = list[0];
      return { key, summary: t.parentSummary ?? key, status: t.parentStatus ?? "", type: "Epic", inSprint: false, url: t.url?.replace(new RegExp(`${t.key}$`), key), children: list.map((x) => x.key), suggested: true };
    });
}

// Your tickets with their newest session, the epic whose worktree they're stacked in, spend and kind of work
async function ticketsWithWork(fresh: boolean) {
  const wtKeys = (await allWorktrees(false)).filter((w) => !w.main && w.ticket).map((w) => w.ticket!);
  const [sprint, tickets, epics] = await Promise.all([activeSprint(), myTickets(fresh), worktreeEpics(wtKeys, fresh)]);
  const last = lastSessions();
  const costs = ticketSpend();
  const spend = (key: string) => {
    const t = costs.get(key);
    return t && { spent: t.spent, limit: t.limit, unit: t.unit, warnPct: t.warnPct };
  };
  const epicOf = new Map(epics.flatMap((e) => e.children.map((k) => [k, e.key] as const)));
  for (const e of featureEpics(tickets as TrackerTicket[], epicOf)) {
    epics.push(e);
    for (const k of e.children) epicOf.set(k, e.key);
  }
  return {
    sprint,
    tickets: tickets.map((t) => ({ ...t, lastSession: last.get(t.key) ?? null, epic: epicOf.get(t.key), spend: spend(t.key), kind: templateFor(t)?.name, finished: finished(t) })),
    epics: epics.map((e) => ({ ...e, lastSession: last.get(e.key) ?? null, spend: spend(e.key) })),
  };
}

// What the plugins on here and on each node add to the pipeline; a node that doesn't answer is a warning
async function allTicketRoads(c: Parameters<typeof pluginTicketRoads>[0]): Promise<PluginRoads[]> {
  const theirs = nodesUp()
    .filter((node) => placedOn(node).length)
    .map((node) => requestWork<PluginRoads[]>(node, "pipeline.roads", c, 30_000).catch((e: Error) => [{ plugin: "", name: node, roads: {}, error: e.message }]));
  return [...(await pluginTicketRoads(c)), ...(await Promise.all(theirs)).flat()];
}

async function pipeline(fresh: boolean) {
  const [{ tickets }, prs, worktrees, cards] = await Promise.all([ticketsWithWork(fresh), Promise.all([myPrs(fresh), reviewQueue(fresh)]), allWorktrees(false), board()]);
  const s = getSettings().pipeline;
  const input = { tickets, prs: { mine: prs[0], review: prs[1] }, worktrees, cards };
  const agent = mainAgentName();
  const plugins = await allTicketRoads({ tickets: roadTickets(input), agent, fresh });
  return buildPipeline({ ...input, plugins, agent, noCode: s.noCodePattern, noCodeKeys: noCodeKeys(tickets), mainBranches: s.mainBranches.split(",").map((x) => x.trim()).filter(Boolean) });
}

export const work = new Hono()
  .get("/board", async (c) => c.json(await board()))
  .get("/badges", async (c) => c.json(await badges()))
  // the screen was opened: its "since you last looked" count starts again
  .post("/badges/seen", async (c) => {
    const { id } = await c.req.json<{ id: string }>();
    if (typeof id !== "string" || !/^(\/[\w/-]*|plugin:[\w-]+\/[\w-]+)$/.test(id)) return c.json({ error: "a sidebar entry's id" }, 400);
    return c.json(await seen(id));
  })
  // the work built on a teammate's PR catches up with it, through the worktree's Claude
  .post("/stacked/catch-up", async (c) => c.json(await catchUp((await c.req.json<{ worktree: string }>()).worktree)))
  // a failing CI check run here, side by side with CI's result
  .get("/ci/compare", (c) => c.json(getCompare(c.req.query("worktree") ?? "")))
  .post("/ci/compare", async (c) => {
    const { worktree, check } = await c.req.json<{ worktree: string; check?: string }>();
    return c.json(await startCompare(worktree, check));
  })
  .post("/ci/compare/send", async (c) => c.json(await sendCompare((await c.req.json<{ worktree: string }>()).worktree)))
  .post("/autopilot", async (c) => {
    const { worktree, on } = await c.req.json<{ worktree: string; on: boolean }>();
    if (!(await listWorktrees(false)).some((w) => w.path === worktree && !w.main)) return c.json({ error: "not a worktree" }, 400);
    // a hub doesn't run the automations, so autopilot would try once and then never again
    if (on && config.role === "hub") return c.json({ error: "Autopilot runs where the automations do, on the node. This worktree is on this machine, so it can't have it." }, 400);
    setAutopilot(worktree, on);
    return c.json({ ok: true });
  })
  // ask these code host logins to review one of your PRs again
  .post("/prs/:n/rerequest", async (c) => {
    const n = Number(c.req.param("n"));
    const { logins } = await c.req.json<{ logins: string[] }>();
    if (!Number.isInteger(n) || !Array.isArray(logins) || !logins.length || !logins.every((l) => /^[\w.-]+(\/[\w.-]+)?$/.test(l))) return c.json({ error: "a PR number and reviewer logins" }, 400);
    try {
      await requestReview(n, logins);
      await myPrs(true);
      boardChanged();
      return c.json({ ok: true });
    } catch (e) {
      const err = e as Error & { status?: number };
      return c.json({ error: err.message }, (err.status ?? 500) as 400);
    }
  })
  // the week holding this date, this week by default
  .get("/weekly", async (c) => {
    const at = c.req.query("week");
    const d = at && /^\d{4}-\d{2}-\d{2}$/.test(at) ? new Date(`${at}T12:00:00`) : new Date();
    return c.json(await weekly(weekStart(d)));
  })
  // the retro: what you kept correcting Claude on and the checks it looped on, last 7 days. Under /weekly so a hub
  // asks the machine the sessions and runs are on
  .get("/weekly/retro", (c) => c.json(retro()))
  .post("/weekly/retro/refresh", async (c) => {
    await recomputeRetro();
    return c.json(retro());
  })
  .post("/weekly/retro/:id", async (c) => {
    const b = await c.req.json<{ dismissed?: boolean; add?: { target: "user" | "project"; rule: string } }>();
    try {
      if (b.add) await addTheme(c.req.param("id"), b.add.target === "project" ? "project" : "user", String(b.add.rule ?? ""));
      else dismissTheme(c.req.param("id"), b.dismissed !== false);
      return c.json(retro());
    } catch (e) {
      const err = e as Error & { status?: number };
      return c.json({ error: err.message }, (err.status ?? 500) as 400);
    }
  })
  .get("/budgets", (c) => c.json(budgets()))
  // in the unit that's showing, dollars or tokens; null goes back to the default budget, 0 is none for this ticket
  .put("/budgets/:ticket", async (c) => {
    const ticket = c.req.param("ticket");
    const { amount } = await c.req.json<{ amount: number | null }>();
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(ticket)) return c.json({ error: "not a ticket key" }, 400);
    if (amount !== null && !(typeof amount === "number" && Number.isFinite(amount) && amount >= 0)) return c.json({ error: "amount must be a number, or null for the default" }, 400);
    setBudget(ticket, amount);
    return c.json(budgets());
  })
  .post("/verify", async (c) => {
    const { worktree } = await c.req.json<{ worktree: string }>();
    if (!(await listWorktrees(false)).some((w) => w.path === worktree)) return c.json({ error: "not a worktree" }, 400);
    try {
      const job = await runVerify(worktree, true);
      return c.json({ jobId: job?.id ?? null });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  .post("/verify/send", async (c) => {
    try {
      await sendFailure((await c.req.json<{ worktree: string }>()).worktree);
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  .get("/preview", (c) => c.json(previewOf(c.req.query("worktree") ?? "")))
  .post("/preview", async (c) => {
    const { worktree, stop } = await c.req.json<{ worktree: string; stop?: boolean }>();
    if (!(await listWorktrees(false)).some((w) => w.path === worktree)) return c.json({ error: "not a worktree" }, 400);
    try {
      if (stop) return c.json((stopPreview(worktree), { ok: true }));
      return c.json(await startPreview(worktree));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  // what happened since a time, for "while you were away"
  .get("/digest", (c) => {
    const since = Number(c.req.query("since")) || Date.now() - 3600_000;
    return c.json(db.prepare("select at, kind, title, body, link from events_log where at > ? order by at desc limit 80").all(since));
  })
  // focus mode: minutes, or none for until it's turned off; off ends it and sends the summary
  .get("/focus", (c) => c.json(focusState()))
  .post("/focus", async (c) => {
    const b = await c.req.json<{ minutes?: number | null; off?: boolean }>().catch(() => ({}) as { minutes?: number; off?: boolean });
    try {
      if (b.off) {
        const n = endFocus();
        if (n) notify(n);
        return c.json(focusState());
      }
      return c.json(startFocus(b.minutes));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  .delete("/focus/held", (c) => (clearHeld(), c.json(focusState())))
  .post("/board/archive", async (c) => {
    const { id, on } = await c.req.json<{ id: string; on?: boolean }>();
    archive(id, on !== false);
    return c.json({ ok: true });
  })
  .get("/tickets", async (c) => c.json(await ticketsWithWork(c.req.query("fresh") === "1")))
  // any tickets by key, yours or not (a teammate's on the canvas), from the tracker; fresh=1 asks it again
  .get("/tickets/lookup", async (c) => {
    const keys = (c.req.query("keys") ?? "").split(",").map((k) => k.trim().toUpperCase()).filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k)).slice(0, 50);
    return c.json(await statusesOf(keys, c.req.query("fresh") === "1").catch(() => []));
  })
  // the ticket pipeline: every ticket on its road, with what plugins add
  .get("/pipeline", async (c) => c.json(await pipeline(c.req.query("fresh") === "1")))
  // one of a plugin's pipeline actions, on the machine the plugin runs on
  .post("/pipeline/act", async (c) => {
    const { plugin, action, key } = await c.req.json<{ plugin: string; action: string; key: string }>();
    if (![plugin, action, key].every((x) => typeof x === "string" && x)) return c.json({ error: "a plugin, an action and a ticket" }, 400);
    try {
      const node = pluginMachine(plugin);
      if (!node) return c.json(await actPluginRoad(plugin, action, key));
      const res = await requestWork<RunOptionStarted>(node, "pipeline.act", { plugin, action, key }, 60_000);
      if (res.term) await refreshTerms(node).catch(() => {});
      return c.json(res);
    } catch (e) {
      const err = e as Error & { status?: number };
      return c.json({ error: err.message }, (err.status ?? 500) as 400);
    }
  })
  // a new ticket in the tracker, assigned to you, to start a task on: what it can ask for, and making one
  // a ticket's description, acceptance criteria, parent and comments, for an agent starting on it
  .get("/tickets/:key/detail", async (c) => {
    try {
      const d = await ticketDetail(c.req.param("key"));
      return d ? c.json(d) : c.json({ error: `no ticket ${c.req.param("key")}` }, 404);
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 502) as 502);
    }
  })
  // the statuses a ticket can be moved to from here, when the tracker can move them
  .get("/tickets/statuses", (c) => c.json({ canMove: canMove(), statuses: canMove() ? statusConfig().statusOrder : [] }))
  .post("/tickets/:key/status", async (c) => {
    const { status } = await c.req.json<{ status: string }>();
    try {
      await moveTicket(c.req.param("key"), status);
      const [t] = await statusesOf([c.req.param("key")], true);
      return c.json(t ?? { key: c.req.param("key"), status });
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 502) as 502);
    }
  })
  .get("/tickets/new", async (c) => c.json(await createOptions()))
  .post("/tickets/new", async (c) => {
    try {
      const t = await createTicket(await c.req.json<NewTicket>());
      await myTickets(true).catch(() => {});
      return c.json(t);
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 400) as 400);
    }
  })
  // Sets up the one worktree an epic's stacked tickets are worked in
  .post("/epics", async (c) => {
    const key = ticketOf((await c.req.json<{ input: string }>()).input);
    if (!key) return c.json({ error: `paste an epic key or link (${config.repo.keyPattern})` }, 400);
    const info = await epicInfo(key);
    if (!info.isEpic) return c.json({ error: `${key} isn't an epic` }, 400);
    // already has a worktree: just make sure it's tied to the epic
    const existing = (await allWorktrees(false)).find((w) => !w.main && (w.ticket === key || w.path.includes(`/${key}/`)));
    if (existing && !existing.node) {
      link(key, existing.path);
      return c.json({ existing: existing.path });
    }
    if (existing) return c.json({ existing: existing.path });
    try {
      const node = repoNode();
      if (node) return c.json(tracked(node, await requestWork<Job>(node, "worktrees.create", { key, summary: info.summary, type: "Epic" })));
      return c.json(createWorktree(key, info.summary, { template: templateFor({ summary: info.summary, type: "Epic" }) }));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  })
  .get("/sprints", async (c) => c.json(await sprints()))
  .get("/prs", async (c) => {
    const fresh = c.req.query("fresh") === "1";
    const [mine, review] = await Promise.all([myPrs(fresh), reviewQueue(fresh).then(withoutReviewing)]);
    return c.json({ mine, review });
  })
  .get("/prs/:n/fix", async (c) => c.json(await fixPlan(Number(c.req.param("n")), c.req.query("kind") === "comments" ? "comments" : "checks")))
  .get("/deploys", async (c) => c.json(await deploys(c.req.query("since") ?? new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10))))
  .get("/worktrees", async (c) => {
    refreshSizes();
    return c.json(await allWorktrees(true));
  })
  // made where the repo is: this machine, or the node that has it when this one doesn't
  .post("/worktrees", async (c) => {
    const { key, summary, type, template, node: asked } = await c.req.json<{ key: string; summary: string; type?: string; template?: string; node?: string }>();
    const node = asked && asked !== "local" ? asked : asked ? undefined : repoNode();
    try {
      if (node) return c.json(tracked(node, await requestWork<Job>(node, "worktrees.create", { key, summary, type, template })));
      return c.json(createWorktree(key, summary ?? "", { template: templateFor({ summary, type }, template) }));
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 400) as 400);
    }
  })
  // a node's worktree opens in an editor here, reaching into the node over ssh
  .post("/worktrees/open", async (c) => {
    // node: the machine the folder is on, when the caller knows it (a terminal's folder needn't be a worktree)
    const b = await c.req.json<{ path: string; node?: string }>();
    const path = b.path;
    const node = b.node && b.node !== "local" ? b.node : await findOwner(path);
    return c.json(node ? openRemote(path, hostOf(node)) : openInEditor(path));
  })
  .get("/worktrees/clean", async (c) => {
    const fresh = c.req.query("fresh") === "1";
    const theirs = await Promise.all(nodesUp().map((node) => requestWork<Candidate[]>(node, "worktrees.cleanPlan", { fresh }, 60_000).then((l) => l.map((x) => ({ ...x, node })), () => [])));
    return c.json([...(await cleanupPlan(fresh)), ...theirs.flat()]);
  })
  // each machine removes its own, one job each; the first one's id is what the screen follows
  .post("/worktrees/clean", async (c) => {
    const { paths } = await c.req.json<{ paths: string[] }>();
    const by = new Map<string, string[]>();
    for (const p of paths ?? []) by.set(ownerOf(p) ?? "", [...(by.get(ownerOf(p) ?? "") ?? []), p]);
    try {
      const jobs = await Promise.all([...by].map(([node, list]) => (node ? requestWork<Job>(node, "worktrees.clean", { paths: list }).then((j) => tracked(node, j)) : cleanChecked(list))));
      return c.json(jobs[0] ?? { error: "nothing to remove" });
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 400) as 400);
    }
  })
  .post("/worktrees/delete", async (c) => {
    const { path } = await c.req.json<{ path: string }>();
    const node = await findOwner(path);
    try {
      return c.json(node ? tracked(node, await requestWork<Job>(node, "worktrees.delete", { path })) : await deleteChecked(path));
    } catch (e) {
      return c.json({ error: (e as Error).message }, ((e as { status?: number }).status ?? 400) as 400);
    }
  })
  .post("/links", async (c) => {
    const { ticket, worktree, remove } = await c.req.json<{ ticket: string; worktree: string; remove?: boolean }>();
    (remove ? unlink : link)(ticket, worktree);
    return c.json({ ok: true });
  })
  .get("/usage/tools", (c) => c.json(toolReport(Math.min(Math.max(Number(c.req.query("days")) || 30, 1), 365))))
  .get("/usage", async (c) => {
    const days = Number(c.req.query("days")) || 30;
    return c.json(c.req.query("agent") === "codex" ? await codexReport(days) : { agent: "claude", ...(await usageReport(days)) });
  })
  .get("/usage/agents", (c) => c.json(usageAgents()))
  .get("/reviews", async (c) => c.json(await listReviews()))
  .post("/reviews/check", async (c) => {
    const pr = parsePr((await c.req.json<{ input: string }>()).input);
    if (!pr) return c.json({ error: "paste a pull request link or number" }, 400);
    const [info, pending] = await Promise.all([prInfo(pr), pendingReview(pr)]);
    return c.json({ ...info, repo: pr.repo, number: pr.n, pending: pending ?? null });
  })
  // your last review of a PR and what changed since, null when there's none
  .get("/reviews/last", async (c) => {
    const pr = parsePr(c.req.query("pr") ?? "");
    if (!pr) return c.json({ error: "a pull request link or number" }, 400);
    return c.json((await lastReview(pr)) ?? null);
  })
  // the points reviewers keep raising; refresh works them out again, fetching the comments missing first
  .get("/reviews/lessons", (c) => c.json(reviewLessons()))
  .post("/reviews/lessons/refresh", async (c) => {
    await recompute();
    return c.json(reviewLessons());
  })
  .post("/reviews/lessons/:id", async (c) => {
    const { dismissed } = await c.req.json<{ dismissed: boolean }>();
    dismissLesson(c.req.param("id"), dismissed);
    return c.json(reviewLessons());
  })
  .post("/reviews", async (c) => c.json(await startReview(await c.req.json())))
  .post("/reviews/:id/reopen", async (c) => c.json(await reopenReview(Number(c.req.param("id")))))
  .get("/reviews/:id", async (c) => {
    const r = await getReview(Number(c.req.param("id")));
    return r ? c.json(r) : c.notFound();
  })
  .get("/jobs", (c) => c.json(listJobs()))
  .get("/jobs/:id", (c) => {
    const job = getJob(c.req.param("id"));
    return job ? c.json(job) : c.notFound();
  });
