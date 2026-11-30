import { db } from "./db.ts";
import { movedKey, setKeyMoves } from "./util.ts";

// When the tracker answers a key with another one of the same number (APP-6721 comes back as KOI-6721), the whole
// project moved. That's kept, so every old key cockpit still holds reads as the new one, and the cards and links
// saved under the old key move over.
db.exec("create table if not exists key_moves (from_prefix text primary key, to_prefix text not null, at integer not null)");
const all = () => db.prepare<[], { from_prefix: string; to_prefix: string }>("select from_prefix, to_prefix from key_moves").all();
setKeyMoves(all().map((r) => [r.from_prefix, r.to_prefix]));

const split = (key: string) => {
  const m = key.toUpperCase().match(/^([A-Z][A-Z0-9_]*)-(\d+)$/);
  return m ? { prefix: m[1], num: m[2] } : undefined;
};

export function learnMoves(asked: string[], got: { key: string }[]) {
  const askedSet = new Set(asked.map((k) => k.toUpperCase()));
  let learned = false;
  for (const t of got) {
    const g = split(t.key);
    if (!g || askedSet.has(t.key.toUpperCase())) continue;
    for (const k of askedSet) {
      const a = split(k);
      if (!a || a.num !== g.num || a.prefix === g.prefix) continue;
      db.prepare("insert or replace into key_moves (from_prefix, to_prefix, at) values (?, ?, ?)").run(a.prefix, g.prefix, Date.now());
      moveSaved(a.prefix, g.prefix);
      learned = true;
    }
  }
  if (learned) setKeyMoves(all().map((r) => [r.from_prefix, r.to_prefix]));
}

// the cards on the canvas and the worktree links saved under the old key
function moveSaved(from: string, to: string) {
  const old = `${from}-`;
  try {
    db.prepare("update or ignore canvas_nodes set ref = ? || substr(ref, ?) where kind = 'ticket' and substr(ref, 1, ?) = ?").run(`${to}-`, old.length + 1, old.length, old);
  } catch {}
  try {
    db.prepare("update or ignore links set ticket = ? || substr(ticket, ?) where substr(ticket, 1, ?) = ?").run(`${to}-`, old.length + 1, old.length, old);
  } catch {}
}

// the keys as the tracker knows them now
export const currentKeys = (keys: string[]) => [...new Set(keys.map((k) => movedKey(k.toUpperCase())))];
