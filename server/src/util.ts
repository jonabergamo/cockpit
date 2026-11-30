import { execFile, spawn } from "node:child_process";
import { config } from "./config.ts";

let keyRe = new RegExp(config.repo.keyPattern, "i");
// the active tracker's pattern wins over repo.keyPattern
export const setKeyPattern = (p?: string) => void (keyRe = new RegExp(p || config.repo.keyPattern, "i"));

// A key in a folder path. Paths are matched with the key's own case: worktree folders carry it in capitals, and any
// folder like claude-1000 (Claude Code's temp folder) or node-18 would otherwise read as one.
export function ticketOfPath(path?: string) {
  return movedKey(path?.match(new RegExp(keyRe.source))?.[0]);
}

export function ticketOf(...hay: (string | undefined)[]) {
  for (const s of hay) {
    const m = s?.match(keyRe);
    if (m) return movedKey(m[0].toUpperCase());
  }
}

// Projects the tracker moved to a new key (APP-12 is now KOI-12): worktree folders, branches and cards made
// before still carry the old one, so it's read as the new one. keyMoves.ts learns these and keeps them.
const moves = new Map<string, string>();
export const setKeyMoves = (m: Iterable<[string, string]>) => {
  moves.clear();
  for (const [from, to] of m) moves.set(from.toUpperCase(), to.toUpperCase());
};
export function movedKey<T extends string | undefined>(key: T): T {
  if (!key || !moves.size) return key;
  const i = key.lastIndexOf("-");
  const to = i > 0 ? moves.get(key.slice(0, i).toUpperCase()) : undefined;
  return (to ? `${to}${key.slice(i)}` : key) as T;
}

export function run(cmd: string, args: string[], opts: { cwd?: string; timeout?: number; input?: string; env?: Record<string, string> } = {}) {
  return new Promise<string>((resolve, reject) => {
    const env = opts.env ? { ...process.env, ...opts.env } : undefined;
    const child = execFile(cmd, args, { cwd: opts.cwd, env, timeout: opts.timeout ?? 60_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args.join(" ")}: ${stderr.trim() || err.message}`));
      resolve(stdout);
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

export const runJson = async <T = any>(cmd: string, args: string[], opts?: { cwd?: string; timeout?: number }) =>
  JSON.parse(await run(cmd, args, opts)) as T;

// Only quote when needed, so templates like ssh "code --folder-uri ...{path}" keep working.
// `acli --paginate --json` prints one JSON document per page, back to back.
export function parseConcat(text: string): any[] {
  const out: any[] = [];
  let depth = 0;
  let start = -1;
  let str = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (str) {
      if (ch === "\\") i++;
      else if (ch === '"') str = false;
      continue;
    }
    if (ch === '"') str = true;
    else if (ch === "{" || ch === "[") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" || ch === "]") {
      if (--depth === 0) out.push(JSON.parse(text.slice(start, i + 1)));
    }
  }
  return out;
}

const quote = (s: string) => (/^[\w./:@+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function fill(template: string, vars: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? quote(vars[k]) : m));
}

// Runs a shell command and streams its output, used for the user-configured templates.
export function stream(command: string, onChunk: (s: string) => void, cwd?: string) {
  return new Promise<{ code: number; out: string }>((resolve) => {
    const child = spawn("bash", ["-lc", command], { cwd, env: process.env });
    let out = "";
    const push = (b: Buffer) => {
      const s = b.toString();
      out += s;
      onChunk(s);
    };
    child.stdout.on("data", push);
    child.stderr.on("data", push);
    // a shell that can't start (a folder that isn't on this machine) ends the job instead of the server
    child.on("error", (e) => push(Buffer.from(`${e.message}\n`)));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

// A program run from a login shell (so the PATH has what you installed), with stdin given and stdout read line
// by line as it comes; stderr is kept for when it fails. Arguments go as they are, never through the shell.
// A process that stays up to answer one line at a time (a model kept loaded, say): write sends it a line, each line
// it prints comes to onLine, and onExit says when it's gone
export function spawnServer(cmd: string, args: string[], opts: { onLine: (line: string) => void; onExit: () => void }) {
  const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
  let rest = "";
  child.stdout!.on("data", (b: Buffer) => {
    const lines = (rest + b.toString()).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) if (l.trim()) opts.onLine(l);
  });
  child.stdin!.on("error", () => {});
  child.on("exit", opts.onExit);
  child.on("error", opts.onExit);
  return { write: (line: string) => child.stdin!.write(line + "\n"), kill: () => child.kill() };
}

export function spawnLines(argv: string[], opts: { cwd?: string; input?: string; onLine: (line: string) => void }) {
  const child = spawn("bash", ["-lc", 'exec "$@"', "bash", ...argv], { cwd: opts.cwd, env: process.env, detached: true });
  let rest = "";
  let err = "";
  child.stdout.on("data", (b: Buffer) => {
    const lines = (rest + b.toString()).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) if (l.trim()) opts.onLine(l);
  });
  child.stderr.on("data", (b: Buffer) => void (err = (err + b.toString()).slice(-8000)));
  child.stdin.on("error", () => {});
  child.stdin.end(opts.input ?? "");
  const done = new Promise<{ code: number; stderr: string }>((resolve) =>
    child.on("close", (code) => {
      if (rest.trim()) opts.onLine(rest);
      resolve({ code: code ?? 1, stderr: err });
    }),
  );
  return {
    pid: child.pid,
    done,
    // the whole group, so what it started goes too
    kill: () => {
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {}
    },
  };
}

export const slugify = (s: string, max = 40) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, max)
    .replace(/-$/, "");

export const day = (ts: string | number | Date) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
