import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { config, demo } from "./config.ts";
import { db } from "./db.ts";

// Preferences set from the Settings page, kept in sqlite so every device sees the same ones.
// config.toml stays for what the server needs to start; these are about what the app shows.
db.exec("create table if not exists settings (key text primary key, value text not null)");

const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};



const schema = z.object({
  // auto works out from the Claude login whether the dollars are a bill or only what the tokens would cost on the API
  costs: z.enum(["auto", "real", "api", "hide"]).default("auto"),
  // screens taken out of the nav, by route ("/reviews") or plugin screen ("plugin:<id>/<screen>"). The screens that
  // became tabs keep their route as the tab's id ("/usage"); Code and Memory start out of the sidebar
  hidden: z.array(z.string()).default(["/code", "/memory"]),
  // which plugin provides these when more than one can; empty takes the first that's on
  tracker: z.string().default(""),
  codeHost: z.string().default(""),
  // font family names from the device; empty keeps the ones cockpit ships
  fonts: z
    .object({
      ui: z.string().max(120).default(""),
      code: z.string().max(120).default(""),
      codeSize: z.number().int().min(9).max(24).default(13),
    })
    .default({ ui: "", code: "", codeSize: 13 }),
  // what the Board does on its own
  autopilot: z
    .object({
      // how many times it hands the same PR back to Claude before it stops and asks you
      maxAttempts: z.number().int().min(1).max(10).default(3),
      // new worktrees start with autopilot on
      onByDefault: z.boolean().default(false),
    })
    .prefault({}),
  tasks: z
    .object({
      maxParallel: z.number().int().min(1).max(12).default(3),
      // queued tasks wait while the 5 hour limit is above this
      pauseAbovePct: z.number().int().min(10).max(100).default(85),
      defaultModel: z.string().max(60).default(""),
      // the main coding agent, which tasks are handed to; empty is Claude Code
      defaultAgent: z.string().max(40).default(""),
    })
    .prefault({}),
  verify: z.object({ auto: z.boolean().default(true) }).prefault({}),
  // cockpit updating itself from its git remote when nothing is working, and restarting; otherwise it only says so
  updates: z.object({ auto: z.boolean().default(false) }).prefault({}),
  // quick answers (a plugin's k.ask with quick, the Test button) from a local model through Ollama; no model leaves
  // them to the main agent like every other one-off answer
  quick: z.object({ model: z.string().max(100).default(""), url: z.string().max(200).default("http://127.0.0.1:11434") }).prefault({}),
  // the ticket pipeline on the Work screen: what its Ask for the PR and Answer the review buttons type into a
  // ticket's session, the tickets with no code (a regex over the summary) and the branches a PR into ships, which
  // tell a feature's steps from the rest
  pipeline: z
    .object({
      openPrompt: z.string().max(2000).default("The change looks done. Run the checks, then show me the PR (title, body and labels) so I can approve it before you open it."),
      reviewPrompt: z.string().max(2000).default("PR #{pr} has review comments. Read them, fix what they ask for, reply on each thread, and push."),
      noCodePattern: z.string().max(300).refine(isRegex, "not a valid regular expression").default(String.raw`on[- ]?call|\brota\b|annual leave|holiday`),
      mainBranches: z.string().max(300).default("main, master, staging, develop"),
    })
    .prefault({}),
  // the points reviewers keep raising, read from kept review comments: Ask for the PR has the session check its diff
  // against the top count of them first
  lessons: z.object({ on: z.boolean().default(true), count: z.number().int().min(1).max(15).default(5) }).prefault({}),
  // the permission prompts you answer from cockpit are kept, and a rule you've said yes to this many times (and never
  // no) is offered as an allow rule for Claude Code's settings
  ruleSuggestions: z.object({ on: z.boolean().default(true), threshold: z.number().int().min(2).max(100).default(5) }).prefault({}),
  // the short replies you keep typing, as chips by every reply box; pinned ones always show, hidden ones never
  replies: z
    .object({ on: z.boolean().default(true), pinned: z.array(z.string().max(200)).max(30).default([]), hidden: z.array(z.string().max(200)).max(200).default([]) })
    .prefault({}),
  alerts: z
    .object({
      // busy this long without the transcript growing counts as stuck
      stuckMinutes: z.number().int().min(5).max(240).default(20),
      // waiting this long sends a second, urgent notification
      escalateMinutes: z.number().int().min(0).max(240).default(15),
      // while focus mode is on, "finished" notifications wait in a stack and go out as one summary when it ends
      holdFinished: z.boolean().default(true),
    })
    .prefault({}),
  // focus mode, kept here so it outlives a restart and reaches the nodes, whose phone push plugins hold back too.
  // until 0 is until it's turned off; since is when it started, so the summary counts only this block
  focus: z.object({ on: z.boolean().default(false), since: z.number().default(0), until: z.number().default(0) }).prefault({}),
  away: z.object({ minutes: z.number().int().min(5).max(24 * 60).default(30) }).prefault({}),
  // the wrap-up's "pick up where you left off" on Today: how many days a line stays before it's hidden
  handoff: z.object({ keepDays: z.number().int().min(1).max(30).default(3) }).prefault({}),
  // a panel of reviewers on the canvas: how long their reviews of a turn are waited for before the ones in hand go
  panels: z.object({ waitMinutes: z.number().int().min(1).max(120).default(10) }).prefault({}),
  // the Claude cockpit starts in a terminal: its status line on the card (model, context, cost...) and none in the
  // terminal, or Claude Code's own in the terminal as you set it up
  // voiceSend: what you say to a terminal is sent once it's settled, rather than left for you to read and send
  terminals: z.object({ statusLine: z.enum(["card", "claude"]).default("card"), voiceSend: z.boolean().default(false) }).prefault({}),
  // a recorded run's video: the run's output beside the browser always, never, or only when the run failed
  recording: z.object({ output: z.enum(["auto", "always", "never"]).default("auto") }).prefault({}),
  // tickets moved on by the work itself: to startStatus when an agent starts on one (and to you, when nobody has
  // it). Only ever forward, never out of done.
  ticketFlow: z.object({ on: z.boolean().default(true), startStatus: z.string().max(60).default("In Progress") }).prefault({}),
  // the weekly digest's notification: on this day (0 is Sunday) from this hour
  // the retro on Your week: your corrections of Claude and its fix loops over the last 7 days, as CLAUDE.md rules
  retro: z.object({ on: z.boolean().default(true) }).prefault({}),
  weekly: z.object({ on: z.boolean().default(true), day: z.number().int().min(0).max(6).default(5), hour: z.number().int().min(0).max(23).default(16) }).prefault({}),
  // kinds of work, see templates.ts; the first whose pattern matches a ticket is used
  templates: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        name: z.string().min(1).max(60),
        match: z.string().max(300).default(""),
        vars: z.record(z.string().regex(/^\w+$/), z.string().max(300)).default({}),
        model: z.string().max(60).default(""),
        prompt: z.string().max(4000).default(""),
        autopilot: z.enum(["default", "on", "off"]).default("default"),
        // the terminals a ticket of this kind is set up with, and how they talk; none is the usual pair
        team: z
          .object({
            worktree: z.boolean().default(true),
            terms: z
              .array(
                z.object({
                  id: z.string().regex(/^[\w-]{1,30}$/),
                  name: z.string().min(1).max(40),
                  agent: z.string().max(40).optional(),
                  model: z.string().max(60).optional(),
                  prompt: z.string().max(4000).default(""),
                  planFirst: z.boolean().default(false),
                  cards: z.array(z.enum(["plan", "changes", "runs"])).max(3).default([]),
                }),
              )
              .min(1)
              .max(6),
            lines: z
              .array(
                z.object({
                  from: z.string(),
                  to: z.string(),
                  role: z.enum(["review", "plan", "build", "custom"]),
                  prompt: z.string().max(2000).optional(),
                  both: z.boolean().default(false),
                  limit: z.number().int().min(1).max(30).default(4),
                  when: z.enum(["passing", "failing"]).optional(),
                  // review lines from one terminal with the same panel review together
                  panel: z.string().regex(/^[\w-]{1,40}$/).optional(),
                }),
              )
              .max(15)
              .default([]),
          })
          .superRefine((t, ctx) => {
            const ids = t.terms.map((m) => m.id);
            if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Two of its terminals have the same id" });
            // the canvas has one line between two cards, so a team has one between two terminals, which may go both ways
            const pairs = t.lines.map((l) => [l.from, l.to].sort().join(" and "));
            const twice = pairs.find((p, i) => pairs.indexOf(p) !== i);
            if (twice) ctx.addIssue({ code: "custom", message: `Two lines between ${twice}: make it one, both ways` });
            for (const l of t.lines) {
              if (!ids.includes(l.from) || !ids.includes(l.to)) ctx.addIssue({ code: "custom", message: `A line goes from ${l.from} to ${l.to}, and one of them isn't in the team` });
              if (l.from === l.to) ctx.addIssue({ code: "custom", message: "A line can't go from a terminal to itself" });
              if (l.role === "custom" && !l.prompt?.trim()) ctx.addIssue({ code: "custom", message: "Say what the other end does, on a line in your own words" });
            }
          })
          .optional(),
      }),
    )
    .max(30)
    .default([]),
  // coding agents turned off: left out of the pickers, and work can't be handed to them
  agents: z.object({ off: z.array(z.string().max(40)).max(20).default([]) }).prefault({}),
  // what a ticket's sessions may use before cockpit says so, in dollars or, with costs hidden, millions of tokens.
  // 0 is no budget. Tickets can set their own.
  budget: z
    .object({
      perTicketUSD: z.number().min(0).max(100_000).default(0),
      perTicketMTokens: z.number().min(0).max(100_000).default(0),
      warnPct: z.number().int().min(10).max(100).default(80),
    })
    .prefault({}),
  // which commands count as which kind of run, as regular expressions over the command (quoted text left out).
  // Checked in this order; an empty one turns that kind off.
  runs: z
    .object({
      patterns: z
        .object({
          e2e: z.string().max(400).refine(isRegex, "not a valid regular expression").default(String.raw`\b(maestro|playwright test|cypress run|detox test)\b|\b(pnpm|npm|yarn|bun)\b[^|;&]*\be2e(:\S+)?\b`),
          audit: z.string().max(400).refine(isRegex, "not a valid regular expression").default(String.raw`\b(pnpm|npm|yarn|bun)\b[^|;&]*\baudit\b|\b(pip-audit|cargo audit)\b`),
          typecheck: z.string().max(400).refine(isRegex, "not a valid regular expression").default(String.raw`\b(tsc|mypy|pyright)\b|\b(pnpm|npm|yarn|bun)\b[^|;&]*\b(typecheck|type-check|tsc)\b`),
          lint: z.string().max(400).refine(isRegex, "not a valid regular expression").default(String.raw`\b(eslint|prettier|biome|ruff|flake8)\b|\b(pnpm|npm|yarn|bun)\b[^|;&]*\b(lint|fix:all|format)(:\S+)?\b`),
          unit: z.string().max(400).refine(isRegex, "not a valid regular expression").default(String.raw`\b(jest|vitest|pytest|go test|cargo test)\b|\b(pnpm|npm|yarn|bun)\b[^|;&]*\btest(:\S+)?\b`),
        })
        .prefault({}),
      // how long a failed or cancelled run keeps its video; 0 keeps them
      failedVideoHours: z.number().int().min(0).max(2160).default(24),
      // a failed run you or a script started goes to the agent working there, asked to fix it
      sendFailures: z.boolean().default(false),
      // the "recorded by cockpit" line at the foot of a ticket's image of checks
      imageCredit: z.boolean().default(true),
      // when a check counts as flaky, from its runs over the last days (proofs aside): it passed and failed on the
      // same commit, or it has run at least minRuns times and fails between minFailPct and maxFailPct of them
      flaky: z
        .object({
          minRuns: z.number().int().min(2).max(100).default(6),
          minFailPct: z.number().int().min(1).max(99).default(15),
          maxFailPct: z.number().int().min(1).max(100).default(85),
          days: z.number().int().min(1).max(90).default(30),
        })
        .prefault({}),
    })
    .prefault({}),
  // the overnight queue: tasks marked for it wait until you're away (the button, or these hours; -1 is the button
  // only) and stop once the night has used its cap, in dollars or, with costs hidden, millions of tokens
  overnight: z
    .object({
      capUSD: z.number().min(0).max(10_000).default(10),
      capMTokens: z.number().min(0).max(100_000).default(20),
      fromHour: z.number().int().min(-1).max(23).default(-1),
      toHour: z.number().int().min(0).max(23).default(8),
    })
    .prefault({}),
  // which command runs a CI check here, one "check name = command" per line (* matches anything in the name);
  // a check with none runs the package.json script of the same name, else repo.verifyCommand
  ci: z.object({ local: z.array(z.string().max(400)).max(40).default([]) }).prefault({}),
  // the instructions for the sprint report's additional notes; empty uses the built-in ones
  // liveBranch: the branch that is production, so the notes can tell shipped work from work still on its way
  // where each kind of work runs when there are other machines: "auto", "here" (this machine) or a machine's id
  machines: z
    .object({
      placement: z
        .object({
          automations: z.string().max(40).default("auto"),
          headless: z.string().max(40).default("auto"),
          whisper: z.string().max(40).default("auto"),
          quick: z.string().max(40).default("auto"),
        })
        .prefault({}),
      // plugins that run on a node instead of here, by id: the hub shows their screens and passes their routes on
      plugins: z.record(z.string(), z.string().max(40)).default({}),
    })
    .prefault({}),
  notes: z
    .object({ prompt: z.string().max(8000).default(""), maxChars: z.number().int().min(0).max(20000).default(0), liveBranch: z.string().max(100).default("") })
    .prefault({}),
});
export type Settings = z.infer<typeof schema>;

// Rows outside the schema, like the plugins' on/off state and settings
export function readRow<T>(key: string): T | undefined {
  const row = db.prepare("select value from settings where key = ?").get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}
export const writeRow = (key: string, value: unknown) => {
  const r = db.prepare("insert or replace into settings (key, value) values (?, ?)").run(key, JSON.stringify(value));
  if (key === "plugins") changed();
  return r;
};

// the settings and plugins' set up changed, which a hub passes on to its nodes
const watchers = new Set<() => void>();
export const onSettingsChanged = (fn: () => void) => (watchers.add(fn), () => void watchers.delete(fn));
const changed = () => {
  for (const fn of watchers) fn();
};

// Once, for settings saved before the sidebar went from 13 core screens to 8. Worktrees, Workflows, Your week and
// Usage became tabs and keep their ids, so a hidden one now hides its tab. "/report" was the Sprint report and is now
// the Reports screen, so it becomes the Sprint tab, unless the week and usage were hidden too and nothing of it showed.
// Tasks is a filter on Work that can't be hidden, and Code and Memory leave the sidebar as they do for new installs.
export function moveHidden() {
  if (readRow<number>("navVersion") === 2) return;
  const hidden = readRow<string[]>("hidden");
  if (Array.isArray(hidden)) {
    const all = hidden.includes("/weekly") && hidden.includes("/usage");
    const next = hidden.filter((h) => h !== "/tasks").map((h) => (h === "/report" && !all ? "/report#sprint" : h));
    for (const id of ["/code", "/memory"]) if (!next.includes(id)) next.push(id);
    writeRow("hidden", next);
  }
  writeRow("navVersion", 2);
}
moveHidden();

export function getSettings(): Settings {
  const rows = db.prepare("select key, value from settings").all() as { key: string; value: string }[];
  const raw = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : schema.parse({});
}

export function putSettings(patch: unknown) {
  const next = schema.parse({ ...getSettings(), ...(patch as object) });
  const put = db.prepare("insert or replace into settings (key, value) values (?, ?)");
  for (const [k, v] of Object.entries(next)) put.run(k, JSON.stringify(v));
  changed();
  return next;
}

export type Billing = { kind: "subscription" | "api" | "unknown"; why: string };

const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8").catch(() => "{}"));

// Claude Code writes a dollar total into every transcript, priced at API rates whatever the login.
// It is a real bill only when Claude runs on an API key or a cloud provider; on a Pro/Max/Team/Enterprise plan it is just a comparison.
export async function detectBilling(): Promise<Billing> {
  if (demo) return { kind: "subscription", why: "you're logged in with a Claude plan" };
  const settings = await readJson(join(config.claude.dir, "settings.json"));
  const env = { ...settings.env, ...process.env };
  if (env.CLAUDE_CODE_USE_BEDROCK === "1") return { kind: "api", why: "Claude runs on Amazon Bedrock" };
  if (env.CLAUDE_CODE_USE_VERTEX === "1") return { kind: "api", why: "Claude runs on Google Vertex AI" };
  if (env.CLAUDE_CODE_USE_FOUNDRY === "1") return { kind: "api", why: "Claude runs on Microsoft Foundry" };
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || settings.apiKeyHelper) return { kind: "api", why: "Claude uses an API key" };

  const account = (await readJson(join(homedir(), ".claude.json"))).oauthAccount;
  if (!account) return { kind: "unknown", why: "no Claude login found on this machine" };
  const plan = [account.billingType, account.seatTier, account.userRateLimitTier, account.subscriptionType].filter(Boolean).join(" ");
  if (/subscription|max|pro|team|enterprise|seat/i.test(plan)) return { kind: "subscription", why: "you're logged in with a Claude plan" };
  return { kind: "api", why: "you're logged in with a Console account, billed per token" };
}
