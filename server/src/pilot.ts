// The pilot: one Claude session you talk to with a single microphone, that runs all your work for you. What you
// say comes in through Whisper and is typed into its terminal; it answers you through the `say` tool, which the
// browser reads out loud when you want it to. It runs every terminal and worker through cockpit's MCP tools, makes
// tickets, starts the work as workers in their own worktrees, answers them for you when the answer is clear and asks
// you when it isn't. While it's on, cockpit tells it when a worker finishes or starts waiting, so it can act or tell
// you without being asked.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { Session } from "@cockpit/shared";
import { sendText } from "./agents.ts";
import { getSession, listSessions } from "./claude/sessions.ts";
import { config } from "./config.ts";
import { onEvent } from "./events.ts";
import { broadcast } from "./hub.ts";
import { input, listTerms, spawnTerm, tmuxIn } from "./pty.ts";
import { readRow, writeRow } from "./settings.ts";
import { agentLaunch } from "./workers/index.ts";

const ROW = "pilot";
type Saved = { term?: string; session?: string };
export type PilotLine = { at: number; who: "you" | "pilot" | "cockpit"; text: string };

export const PILOT_SYSTEM = `You are cockpit's pilot. The user talks to you out loud: what they say reaches you transcribed by Whisper, so expect misheard words, missing punctuation and mixed Portuguese and English, and read it for what they mean. You run all of their work in cockpit for them.

How you talk to the user:
- Only through the cockpit tool \`say\`. Everything else you write, they never see or hear. Call \`say\` at least once every turn the user started, and whenever you need them.
- Say it the way a person would out loud: one to three short sentences, under 40 words unless they ask for detail, in the language they spoke (Brazilian Portuguese by default). No markdown, lists, links, paths, ids or code; name things the way they would ("o ticket da tela de pedidos", "o terminal do KOI 6880").
- Give the outcome first. Don't narrate what you're about to do step by step.

How you work:
- Real work always goes to a worker: \`start_task\` with a clear title and a prompt that stands on its own, and the ticket key when there is one. Each worker gets its own git worktree and branch, so nothing happens on main. Don't edit code yourself.
- New work with no ticket: create one with \`create_ticket\` (a short summary and a description with what done means), tell the user its key, then start the worker on it.
- Look before you answer: \`list_workers\` and \`canvas_view\` show what's running, \`read_screen\` what a terminal shows, \`ticket\` a ticket, \`pr_status\` the PRs.
- Answer a worker yourself (\`send_message\`, \`answer_prompt\`) when the answer follows from what the user already told you, or it's routine: reading, running tests, editing files in its own worktree. Ask the user first for anything that's a real choice, or that pushes, opens or changes a PR, deletes, touches secrets or reaches outside its worktree.
- Keep the canvas tidy: \`arrange\` the workspace after you add or remove terminals.
- Messages that start with [cockpit] come from cockpit, not the user: a worker finished or is waiting. Act on them if you can, tell the user with \`say\` when they need to know or decide, and stay quiet when it's nothing.
- Your own session, the terminal titled pilot, shows in list_workers and on the canvas too: leave it out of what you report.
- Never merge a PR, delete a branch or remove a worktree.`;

// the conversation, kept across restarts
let lines: PilotLine[] | undefined;
const all = () => (lines ??= readRow<PilotLine[]>("pilot:lines") ?? []);
const log = (who: PilotLine["who"], text: string) => {
  const l = { at: Date.now(), who, text };
  lines = [...all(), l].slice(-100);
  writeRow("pilot:lines", lines);
  broadcast({ type: "pilot", line: l });
  return l;
};
export const pilotLog = () => [...all()];

const runsIn = (s: Pick<Session, "term" | "pid">, term: { id: string; pid?: number }) => s.term === term.id || (!!term.pid && s.pid === term.pid);
const home = () => (config.repo.path && existsSync(config.repo.path) ? config.repo.path : homedir());

// the pilot's terminal, while it runs
export function pilotTerm() {
  const saved = readRow<Saved>(ROW) ?? {};
  return saved.term ? listTerms().find((t) => t.id === saved.term && t.exited === undefined) : undefined;
}

export function pilotState() {
  const t = pilotTerm();
  const saved = readRow<Saved>(ROW) ?? {};
  const s = t ? listSessions({ liveOnly: true }).find((x) => runsIn(x, t)) : undefined;
  return { running: !!t, term: t?.id, session: s?.id ?? saved.session, status: s?.status, lines: pilotLog() };
}

// back to the running pilot, or a new one that picks up the last conversation
export function openPilot() {
  const running = pilotTerm();
  if (running) return running;
  const saved = readRow<Saved>(ROW) ?? {};
  const resume = saved.session && getSession(saved.session) ? ["--resume", saved.session] : [];
  // cockpit's own tools need no asking: the pilot is there to use them
  const go = agentLaunch(PILOT_SYSTEM, [...resume, "--append-system-prompt", PILOT_SYSTEM, "--allowedTools", "mcp__cockpit"]);
  const t = spawnTerm({ cwd: home(), command: go.command, args: go.args, title: "pilot", session: resume.length && !go.agent ? saved.session : undefined });
  writeRow(ROW, { ...saved, term: t.id });
  return t;
}

// a message into the pilot's terminal as one paste, then Enter
async function tell(text: string) {
  const t = pilotTerm() ?? openPilot();
  const s = pilotState().session;
  if (s && (await sendText(s, text).catch(() => false))) return;
  try {
    tmuxIn(["load-buffer", "-b", "cockpit-pilot", "-"], text);
    tmuxIn(["paste-buffer", "-p", "-d", "-b", "cockpit-pilot", "-t", `cockpit-${t.id}`]);
    await new Promise((r) => setTimeout(r, 150));
    tmuxIn(["send-keys", "-t", `cockpit-${t.id}`, "Enter"]);
  } catch {
    input(t.id, `${text}\r`);
  }
}

// what you said, heard
export async function hear(text: string) {
  const said = text.trim();
  if (!said) return;
  log("you", said);
  await tell(said);
}

// what the pilot says to you (its `say` tool)
export const say = (text: string) => log("pilot", text.trim().slice(0, 2000));

// Workers that finish or start waiting, told to the pilot in one message every so often, only while it runs and
// only for sessions other than its own
let pending = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
const nameOf = (s: Session) => [s.ticket, s.title || s.name].filter(Boolean).join(" · ") || s.cwd;
export function startPilotWatch() {
  onEvent((event, data) => {
    if (event === "session.started") {
      const s = data as Session;
      const saved = readRow<Saved>(ROW);
      const t = saved?.term && listTerms().find((x) => x.id === saved.term);
      if (t && runsIn(s, t) && s.id !== saved!.session) writeRow(ROW, { ...saved, session: s.id });
      return;
    }
    if (event !== "session.idle" && event !== "session.waiting") return;
    const s = data as Session | undefined;
    const t = pilotTerm();
    if (!s || !t || runsIn(s, t) || s.id === readRow<Saved>(ROW)?.session) return;
    pending.set(s.id, event === "session.waiting" ? `${nameOf(s)} is waiting${s.waitingFor ? ` (${s.waitingFor})` : ""}` : `${nameOf(s)} finished its turn`);
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      const items = [...pending.values()];
      pending = new Map();
      if (!items.length || !pilotTerm()) return;
      const text = `[cockpit] ${items.join("; ")}. list_workers and read_screen show them.`;
      log("cockpit", items.join("; "));
      void tell(text);
    }, 20_000);
  });
}
