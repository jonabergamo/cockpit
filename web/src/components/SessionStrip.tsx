import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { Session, TermInfo, Ticket } from "@cockpit/shared";
import { api, qs } from "../lib/api";
import { focusOnCanvas, focusTicketOnCanvas, savedView, useCanvasSelected, useCanvases, useStripGroup } from "../lib/canvas";
import { useLiveSessions } from "../lib/live";
import { ago, shortPath, usd } from "../lib/format";
import { useCost } from "../lib/cost";
import { useOpenSession } from "../lib/openSession";
import { useTickets, useWorktrees } from "../lib/queries";
import { statusLook } from "../lib/status";
import { ReplyPanel } from "./ReplyPanel";
import { Button, Modal } from "./ui";
import { LAST_TERMINAL, useTerms } from "../pages/Terminals";

function label(s: Session) {
  return s.title || s.name || shortPath(s.cwd);
}

const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;
const within = (path: string, root: string) => path === root || path.startsWith(root + "/");

// Where it runs: the worktree's name and its repo, or the folder, plus the branch when it says more than main.
function place(s: Session) {
  const where = s.worktree ? `${base(s.worktree.slice(0, s.worktree.lastIndexOf("/")))} · ${base(s.worktree)}` : base(s.cwd);
  // a session on another machine says which
  const folder = s.node ? `${s.node} · ${where}` : where;
  const branch = s.branch && !["main", "master", "HEAD"].includes(s.branch) && !folder.includes(s.branch) ? s.branch : undefined;
  return { folder, branch };
}

// Fires a browser notification when a session asks you something: a question, a permission prompt, a dialog.
function useIdleAlerts(sessions: Session[]) {
  const prev = useRef(new Map<string, string>());
  useEffect(() => {
    const before = prev.current;
    for (const s of sessions) {
      if (before.has(s.id) && before.get(s.id) !== "waiting" && s.status === "waiting" && document.visibilityState !== "visible" && Notification.permission === "granted") {
        new Notification(`${label(s)} needs you`, { body: s.ticket ? `${s.ticket} · ${shortPath(s.cwd)}` : shortPath(s.cwd), tag: s.id });
      }
    }
    prev.current = new Map(sessions.map((s) => [s.id, s.status]));
    const waiting = sessions.filter((s) => s.status === "waiting").length;
    const busy = sessions.filter((s) => s.status === "busy").length;
    document.title = busy || waiting ? `(${busy}·${waiting}) cockpit` : "cockpit";
  }, [sessions]);
}

// a card at the top: a live session (with the terminal it runs in, when it has one) or a plain shell
type Item = { key: string; session?: Session; term?: TermInfo; ticket?: string; workspace?: string; rank: number; at: number };
type Group = { key: string; ticket?: string; workspace?: string; items: Item[] };

// The live sessions and cockpit's open terminals, one short card each, grouped by the ticket they work on (the rest
// by workspace, once there's more than one) or by workspace, as Settings says. On the canvas a card takes you to its
// terminal there; in tabs, these cards are the tabs.
export function SessionStrip() {
  const cost = useCost();
  const sessions = useLiveSessions();
  const terms = useTerms().data ?? [];
  const worktrees = useWorktrees().data ?? [];
  const tickets = useTickets().data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const groupBy = useStripGroup();
  // a pid only means the same process on the same machine
  const termOf = (s: Session) => terms.find((t) => t.id === s.term || t.session === s.id || (!!t.pid && t.pid === s.pid && (t.node ?? "local") === (s.node ?? "local")));
  // split shells show beside their terminal, not as cards of their own
  const shells = terms.filter((t) => (!t.parent || !terms.some((p) => p.id === t.parent)) && !sessions.some((s) => termOf(s)?.id === t.id));
  // the terminal open on the Terminals screen, or the parent of the split that's open there
  const path = useRouterState({ select: (r) => r.location.pathname });
  const picked = useRouterState({ select: (r) => (r.location.search as { id?: string }).id });
  const askedView = useRouterState({ select: (r) => (r.location.search as { view?: string }).view });
  // on the canvas, the card selected there; in tabs, the terminal open
  const onCanvas = path === "/terminals" && (askedView ?? savedView()) === "canvas";
  const selectedOnCanvas = useCanvasSelected();
  const canvases = useCanvases().data ?? [];
  const workspaceOf = (term?: string) => (canvases.length > 1 && term ? canvases.find((c) => c.nodes.some((n) => n.kind === "term" && n.ref === term))?.name : undefined);
  // the ticket a terminal works on: its session's, or the worktree it sits in
  const ticketOf = (cwd?: string, node?: string) => (cwd ? worktrees.find((w) => !w.main && w.ticket && (w.node ?? "local") === (node ?? "local") && within(cwd, w.path))?.ticket : undefined);
  const mineSummary = (key: string) => [...(tickets?.tickets ?? []), ...(tickets?.epics ?? [])].find((t) => t.key === key)?.summary;
  const shown = (() => {
    if (path !== "/terminals") return undefined;
    if (onCanvas) return selectedOnCanvas;
    let id = picked;
    try {
      id ??= localStorage.getItem(LAST_TERMINAL) ?? undefined;
    } catch {}
    const t = terms.find((x) => x.id === id);
    return t?.parent && terms.some((p) => p.id === t.parent) ? t.parent : id;
  })();
  const openSession = useOpenSession();
  const [opening, setOpening] = useState<string>();
  const [replying, setReplying] = useState<Session>();
  const [err, setErr] = useState<string>();
  const open = async (s: Session) => {
    setOpening(s.id);
    setErr(undefined);
    try {
      // on the canvas, its card comes into view however many times it's clicked
      focusOnCanvas(await openSession(s));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setOpening(undefined);
    }
  };
  // the open terminal's card scrolls into sight when it's off to the side
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shown) strip.current?.querySelector(`[data-term="${shown}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown, terms.length]);
  // Closing several in a row: a closed card leaves a gap of its size until the mouse leaves the strip, as browser
  // tabs do, so the next × stays under the pointer. The layout is held as it was at the first close.
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [frozen, setFrozen] = useState<{ key: string; items: string[] }[]>();
  const layoutNow = useRef<{ key: string; items: string[] }[]>([]);
  const thaw = () => {
    setFrozen(undefined);
    setClosed(new Set());
  };
  // closes its terminal, which ends what runs in it; an agent without a terminal is ended instead
  const close = async (key: string, t: TermInfo | undefined, s?: Session, hold = true) => {
    setErr(undefined);
    if (hold) setFrozen((f) => f ?? layoutNow.current);
    setClosed((c) => new Set(c).add(key));
    try {
      if (t) await api.del(`/code/terms/${t.id}`);
      else if (s) await api.post(`/agents/sessions/${s.id}/close`, {});
    } catch (e) {
      setClosed((c) => (c.delete(key), new Set(c)));
      setErr(e instanceof Error ? e.message : String(e));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["terms"] });
    if (t && t.id === shown) navigate({ to: "/terminals", search: { id: undefined }, replace: true });
  };
  const [perm, setPerm] = useState(typeof Notification !== "undefined" ? Notification.permission : "denied");
  useIdleAlerts(sessions);

  // Cards keep their place: oldest first, by when the terminal (or the session) started. What it's doing shows in
  // its colour, and what waits on you is counted at the start of the strip, so nothing moves when a status changes.
  const rank = (s: Session) => (s.status === "waiting" ? 3 : s.status === "busy" ? 2 : 1);
  const items: Item[] = [
    ...sessions.map((s) => {
      const term = termOf(s);
      return { key: s.id, session: s, term, ticket: s.ticket || ticketOf(term?.cwd ?? s.cwd, s.node), workspace: workspaceOf(term?.id), rank: rank(s), at: term?.createdAt ?? s.startedAt };
    }),
    ...shells.map((t) => ({ key: t.id, term: t, ticket: ticketOf(t.cwd, t.node), workspace: workspaceOf(t.id), rank: 0, at: t.createdAt })),
  ];
  const groups = new Map<string, Group>();
  for (const it of items) {
    const key = groupBy === "ticket" && it.ticket ? `t:${it.ticket}` : it.workspace ? `w:${it.workspace}` : "";
    const g = groups.get(key) ?? { key, ...(key.startsWith("t:") ? { ticket: it.ticket } : key ? { workspace: it.workspace } : {}), items: [] };
    g.items.push(it);
    groups.set(key, g);
  }
  // groups by their oldest card, the cards nobody grouped last
  const first = (g: Group) => Math.min(...g.items.map((i) => i.at));
  const ordered = [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || first(a) - first(b) || a.key.localeCompare(b.key));
  for (const g of ordered) g.items.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  layoutNow.current = ordered.map((g) => ({ key: g.key, items: g.items.map((i) => i.key) }));
  // what the strip draws: the held layout while closing (a closed card as a gap, anything new at the end), or the live one
  type Slot = { group: Group; cells: (Item | string)[] };
  const slots: Slot[] = (() => {
    if (!frozen) return ordered.map((g) => ({ group: g, cells: g.items.filter((i) => !closed.has(i.key)) }));
    const byKey = new Map(items.map((i) => [i.key, i]));
    const placed = new Set(frozen.flatMap((g) => g.items));
    const out: Slot[] = frozen.map((f) => ({ group: groups.get(f.key) ?? { key: f.key, items: [], ...(f.key.startsWith("t:") ? { ticket: f.key.slice(2) } : f.key ? { workspace: f.key.slice(2) } : {}) }, cells: f.items.map((k) => (closed.has(k) ? k : (byKey.get(k) ?? k))) }));
    for (const g of ordered) {
      const fresh = g.items.filter((i) => !placed.has(i.key));
      if (!fresh.length) continue;
      const at = out.find((x) => x.group.key === g.key);
      if (at) at.cells.push(...fresh);
      else out.push({ group: g, cells: fresh });
    }
    return out;
  })();
  const waiting = items.filter((i) => i.session?.status === "waiting" && !closed.has(i.key));
  // the cards of a group that can be closed from here
  const closable = (it: Item) => !!it.term || (!!it.session?.agent && !it.session.term);
  const closeGroup = async (g: Group) => {
    const all = g.items.filter((i) => closable(i) && !closed.has(i.key));
    if (!all.length) return;
    const busy = all.filter((i) => i.session?.status === "busy").length;
    const name = g.ticket ?? g.workspace ?? "these terminals";
    if (!confirm(`Close the ${all.length} terminal${all.length === 1 ? "" : "s"} of ${name}?${busy ? ` ${busy} ${busy === 1 ? "is" : "are"} still working and will stop.` : ""}`)) return;
    setFrozen((f) => f ?? layoutNow.current);
    await Promise.allSettled(all.map((i) => close(i.key, i.term, i.session, false)));
  };
  // a single group needs no heading
  const headed = ordered.length > 1 || !!ordered[0]?.key;
  // a teammate's ticket isn't in your list: its title comes from the tracker
  const others = [...new Set(ordered.flatMap((g) => (g.ticket && !mineSummary(g.ticket) ? [g.ticket] : [])))].sort();
  const looked = useQuery({ queryKey: ["ticket-lookup-many", others], queryFn: () => api.get<Ticket[]>(`/tickets/lookup${qs({ keys: others.join(",") })}`), enabled: !!tickets && others.length > 0, staleTime: 10 * 60_000 });
  const summaryOf = (key: string) => mineSummary(key) ?? looked.data?.find((t) => t.key === key)?.summary;

  const goTicket = (key: string) => {
    navigate({ to: "/terminals", search: { ticket: key, view: "canvas" } });
    focusTicketOnCanvas(key);
  };

  const card = (it: Item, g: Group) => {
    const s = it.session;
    const t = it.term;
    if (s) {
      const where = place(s);
      const look = statusLook(s.status, s.waitingFor, s.background);
      const canClose = closable(it);
      // the ticket is in the group's heading; a workspace too
      const ticket = !g.ticket && it.ticket;
      return (
        <div key={it.key} data-term={t?.id} className="relative shrink-0 group/card">
          <button
            onClick={() => open(s)}
            onAuxClick={(e) => e.button === 1 && canClose && (e.preventDefault(), close(it.key, t, s))}
            disabled={opening === s.id}
            className={`group text-left relative overflow-hidden w-[200px] rounded-md border pl-2.5 pr-2 py-1 bg-raised hover:border-faint ${look.border} ${s.status === "busy" && !s.background ? "sweep" : ""} ${t && t.id === shown ? "ring-1 ring-cobalt" : ""}`}
            title={`${label(s)}\n${[s.ticket, where.folder, where.branch].filter(Boolean).join(" · ")}\nClick to go to its terminal${canClose ? ", middle-click to close it" : ""}`}
          >
            <span className={`absolute left-0 top-0 bottom-0 w-1 ${look.dot} ${s.status === "idle" ? "opacity-50" : ""}`} />
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-[13px] flex-1">{label(s)}</span>
              {s.costUSD && !cost.hidden ? (
                <span className="text-[11px] text-muted" title={`${cost.label}. ${cost.hint}`}>
                  {usd(s.costUSD)}
                </span>
              ) : null}
              {canClose && <span className="w-4 shrink-0" />}
            </div>
            <div className="flex items-center gap-1.5 text-[12px] text-muted min-w-0">
              <span className={`shrink-0 ${look.text}`} title={look.hint}>
                {opening === s.id ? "opening" : look.label}
              </span>
              {ticket && <span className="shrink-0 rounded bg-ground px-1 font-mono text-[11px] text-ink">{ticket}</span>}
              {!g.workspace && it.workspace && <span className="truncate text-faint">· {it.workspace}</span>}
              <span className="truncate ml-auto shrink-0">{ago(s.updatedAt)}</span>
            </div>
          </button>
          {s.status !== "busy" && (
            <button
              onClick={() => setReplying(s)}
              className={`absolute right-1 bottom-1 rounded px-1.5 text-[11px] leading-5 ${s.status === "waiting" ? "bg-amber-soft text-amber" : "bg-ground text-muted"} opacity-0 group-hover/card:opacity-100 focus:opacity-100 max-md:opacity-100`}
              title="Answer it from here"
            >
              Reply
            </button>
          )}
          {canClose && <CloseX onClick={() => close(it.key, t, s)} title={t ? "Close its terminal, which ends the session" : "End this session"} />}
        </div>
      );
    }
    return (
      <div key={it.key} data-term={t!.id} className="relative shrink-0 group/card">
        <button
          onAuxClick={(e) => e.button === 1 && (e.preventDefault(), close(it.key, t))}
          onClick={() => {
            navigate({ to: "/terminals", search: { id: t!.id } });
            focusOnCanvas(t!.id);
          }}
          className={`text-left relative overflow-hidden w-[200px] rounded-md border border-line pl-2.5 pr-2 py-1 bg-raised hover:border-faint ${t!.id === shown ? "ring-1 ring-cobalt" : ""}`}
          title={`${t!.command}\n${t!.node && t!.node !== "local" ? `on ${t!.node}: ` : ""}${t!.cwd}\nstarted ${ago(t!.createdAt)}`}
        >
          <span className={`absolute left-0 top-0 bottom-0 w-1 ${t!.state === "disconnected" ? "bg-amber" : t!.exited === undefined ? "bg-green opacity-50" : "bg-line"}`} />
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium text-[13px] flex-1">{t!.title}</span>
            <span className="w-4 shrink-0" />
          </div>
          <div className="flex items-center gap-1.5 text-[12px] text-muted min-w-0">
            <span className="shrink-0">{t!.state === "disconnected" ? "reconnecting" : t!.exited === undefined ? "shell" : "exited"}</span>
            <span className="truncate text-faint">{[t!.node && t!.node !== "local" ? t!.node : "", base(t!.cwd)].filter(Boolean).join(" · ")}</span>
            <span className="truncate ml-auto shrink-0">{ago(t!.createdAt)}</span>
          </div>
        </button>
        <CloseX onClick={() => close(it.key, t)} title="Close this terminal" />
      </div>
    );
  };

  return (
    <div ref={strip} onMouseLeave={() => frozen && thaw()} className="drag overlay-gap flex items-stretch gap-2 overflow-x-auto px-4 py-1.5 border-b border-line bg-panel min-h-[58px]">
      {!items.length && !frozen && <div className="text-muted self-center">No sessions running.</div>}
      {waiting.length > 0 && (
        <button
          type="button"
          onClick={() => {
            // the next one that waits, after the one open now
            const at = waiting.findIndex((i) => i.term?.id === shown);
            const next = waiting[(at + 1) % waiting.length];
            if (next.session) void open(next.session);
          }}
          className="shrink-0 self-center sticky left-0 z-10 rounded-md bg-amber-soft text-amber px-2 py-1 text-[12px] font-medium"
          title={`${waiting.map((i) => label(i.session!)).join("\n")}\nClick to go to the next one`}
        >
          {waiting.length} waiting
        </button>
      )}
      {slots.map(({ group: g, cells }) => {
        const card_ = (c: Item | string) => (typeof c === "string" ? <div key={c} className="w-[200px] shrink-0" aria-hidden /> : card(c, g));
        const live = cells.filter((c): c is Item => typeof c !== "string");
        const many = live.filter(closable).length > 1;
        return headed ? (
          <div key={g.key || "rest"} className="shrink-0 flex flex-col gap-0.5 rounded-lg bg-ground/60 px-1.5 pt-0.5 pb-1.5 group/strip" data-strip-group={g.ticket ?? g.workspace ?? "other"}>
            <div className="h-4 flex items-center gap-1.5 px-0.5 text-[11px] text-muted min-w-0 max-w-full">
              {g.ticket ? (
                <button type="button" onClick={() => goTicket(g.ticket!)} className="flex items-center gap-1.5 min-w-0 hover:text-ink" title={`${g.ticket}${summaryOf(g.ticket) ? `: ${summaryOf(g.ticket)}` : ""}\nGo to its card on the canvas`}>
                  <span className="font-mono font-medium text-ink shrink-0">{g.ticket}</span>
                  {summaryOf(g.ticket) && <span className="truncate max-w-[220px]">{summaryOf(g.ticket)}</span>}
                </button>
              ) : (
                <span className="truncate">{g.workspace ?? "Other terminals"}</span>
              )}
              {many && (
                <button
                  type="button"
                  onClick={() => void closeGroup(g)}
                  className="ml-auto shrink-0 rounded px-1 text-faint hover:text-red hover:bg-red-soft opacity-0 group-hover/strip:opacity-100 focus:opacity-100 max-md:opacity-100"
                  title={`Close all ${live.filter(closable).length} terminals here`}
                >
                  Close all
                </button>
              )}
            </div>
            <div className="flex items-stretch gap-1.5">{cells.map(card_)}</div>
          </div>
        ) : (
          cells.map(card_)
        );
      })}
      <Modal open={!!replying} onClose={() => setReplying(undefined)} title={replying ? label(replying) : ""} wide>
        {replying && (
          <div className="space-y-3">
            <ReplyPanel session={sessions.find((x) => x.id === replying.id) ?? replying} onSent={() => {}} />
            <div className="flex justify-end">
              <Button size="sm" variant="ghost" onClick={() => (setReplying(undefined), open(replying))}>
                Open its terminal
              </Button>
            </div>
          </div>
        )}
      </Modal>
      {err && <span className="shrink-0 self-center text-[12px] text-red">{err}</span>}
      {perm === "default" && (
        <button onClick={() => Notification.requestPermission().then(setPerm)} className="shrink-0 self-center text-[12px] text-cobalt hover:underline ml-auto">
          Notify me when a session waits
        </button>
      )}
    </div>
  );
}

function CloseX({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button onClick={onClick} className="absolute right-0.5 top-0.5 size-5 rounded text-faint hover:text-red hover:bg-red-soft text-[13px] leading-none" title={title} aria-label={title}>
      ×
    </button>
  );
}
