import { useState } from "react";
import { inputClass, Modal } from "../ui";

export interface FoundCard {
  id: string;
  canvas: string;
  workspace: string;
  kind: string;
  label: string;
  detail?: string;
}

const KIND = { term: "terminal", ticket: "ticket", note: "note", changes: "changes", runs: "runs", plan: "plan" } as Record<string, string>;

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

// "/" on the canvas: any card on any workspace by its name, and Enter goes to it. A ticket of yours with no card yet
// (or any key typed in full) is offered too, to put on this workspace.
export function CardFinder({
  open,
  cards,
  onClose,
  onPick,
  tickets = [],
  onAddTicket,
}: {
  open: boolean;
  cards: FoundCard[];
  onClose: () => void;
  onPick: (c: FoundCard) => void;
  tickets?: { key: string; summary: string }[];
  onAddTicket?: (key: string) => void;
}) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = cards.filter((c) => words.every((w) => `${c.label} ${c.detail ?? ""} ${c.workspace} ${KIND[c.kind]}`.toLowerCase().includes(w))).slice(0, 30);
  const onCanvas = new Set(cards.filter((c) => c.kind === "ticket").map((c) => c.label.toUpperCase()));
  const typed = q.trim().toUpperCase();
  const toAdd = !onAddTicket || !words.length ? [] : tickets.filter((t) => !onCanvas.has(t.key) && words.every((w) => `${t.key} ${t.summary}`.toLowerCase().includes(w))).slice(0, 6);
  if (onAddTicket && KEY.test(typed) && !onCanvas.has(typed) && !toAdd.some((t) => t.key === typed)) toAdd.unshift({ key: typed, summary: "" });
  const rows = [...shown.map((c) => ({ card: c })), ...toAdd.map((t) => ({ add: t }))];
  const reset = () => {
    setQ("");
    setAt(0);
  };
  const pick = (r?: (typeof rows)[number]) => {
    if (!r) return;
    reset();
    if ("card" in r && r.card) onPick(r.card);
    else if ("add" in r && r.add) onAddTicket?.(r.add.key);
  };
  return (
    <Modal open={open} onClose={onClose} title="Go to a card">
      <input
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setAt((i) => Math.min(i + 1, rows.length - 1));
          else if (e.key === "ArrowUp") setAt((i) => Math.max(i - 1, 0));
          else if (e.key === "Enter") pick(rows[at]);
          else return;
          e.preventDefault();
        }}
        placeholder={onAddTicket ? "A card, or a ticket to put on the canvas" : "A terminal, ticket, note or changes card"}
        className={`${inputClass} w-full`}
        aria-label="Find a card"
      />
      <div className="mt-2 max-h-[50vh] overflow-y-auto -mx-1" role="listbox" aria-label="Cards">
        {shown.map((c, i) => (
          <button key={c.id} type="button" role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => pick(rows[i])} className={`w-full flex items-center gap-2 text-left px-2 py-1.5 rounded text-[13px] ${i === at ? "bg-ground" : ""}`}>
            <span className="text-faint w-16 shrink-0">{KIND[c.kind]}</span>
            <span className="truncate font-medium">{c.label}</span>
            {c.detail && <span className="truncate text-muted">{c.detail}</span>}
            <span className="ml-auto text-faint shrink-0">{c.workspace}</span>
          </button>
        ))}
        {toAdd.map((t, j) => {
          const i = shown.length + j;
          return (
            <button key={`add:${t.key}`} type="button" role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => pick(rows[i])} className={`w-full flex items-center gap-2 text-left px-2 py-1.5 rounded text-[13px] ${i === at ? "bg-ground" : ""}`}>
              <span className="text-cobalt w-16 shrink-0">+ ticket</span>
              <span className="font-medium shrink-0">{t.key}</span>
              <span className="truncate text-muted">{t.summary}</span>
              <span className="ml-auto text-faint shrink-0">put it here</span>
            </button>
          );
        })}
        {!rows.length && <div className="px-2 py-3 text-[13px] text-muted">No card matches.</div>}
      </div>
    </Modal>
  );
}
