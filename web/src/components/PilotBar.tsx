import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { api } from "../lib/api";
import { focusOnCanvas } from "../lib/canvas";
import { loadPilot, microphones, setVoice, startPilot, stopPilot, tellPilot, pickMicrophone, usePilot } from "../lib/pilot";

const MIC_LOOK: Record<string, { label: string; ring: string }> = {
  off: { label: "Talk to the pilot", ring: "" },
  starting: { label: "Starting", ring: "ring-2 ring-faint" },
  listening: { label: "Listening", ring: "ring-2 ring-green/60" },
  hearing: { label: "Hearing you", ring: "ring-2 ring-green" },
  sending: { label: "Understanding", ring: "ring-2 ring-cobalt" },
  error: { label: "Microphone error", ring: "ring-2 ring-red" },
};

// The pilot at the top of every screen: one button opens the microphone (and the pilot, the first time), one turns
// its voice on, and what it last said is beside them. The panel under it has the whole conversation, a box to type
// instead of talking, and the way to its terminal.
export function PilotBar() {
  const p = usePilot();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [mics, setMics] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (open) void microphones().then(setMics).catch(() => {});
  }, [open, p.mic]);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => loadPilot(), []);
  useEffect(() => {
    if (open) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [open, p.lines.length]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const on = p.mic !== "off" && p.mic !== "error";
  const look = MIC_LOOK[p.mic];
  const last = [...p.lines].reverse().find((l) => l.who === "pilot");
  const status = p.speaking ? "Speaking" : p.thinking ? "Thinking" : on ? (p.mic === "listening" && p.missed ? p.missed : look.label) : p.mic === "error" ? (p.error ?? look.label) : "";
  const goTerminal = async () => {
    const s = await api.get<{ term?: string }>("/pilot");
    if (!s.term) return;
    navigate({ to: "/terminals", search: { id: s.term } });
    focusOnCanvas(s.term);
    setOpen(false);
  };

  return (
    <div ref={box} className="relative shrink-0 flex items-center gap-1 px-2 border-b border-line bg-panel" data-pilot>
      <button
        type="button"
        onClick={() => (on ? stopPilot() : void startPilot())}
        className={`relative size-8 rounded-full grid place-items-center ${on ? "bg-green-soft text-green" : "bg-ground text-muted hover:text-ink"} ${look.ring}`}
        title={on ? "Stop listening" : "Talk to the pilot: it runs your terminals, tickets and workers for you"}
        aria-label={on ? "Stop listening" : "Talk to the pilot"}
        aria-pressed={on}
      >
        {on && <span className="absolute inset-0 rounded-full bg-green/20" style={{ transform: `scale(${1 + p.level * 0.6})`, transition: "transform 80ms linear" }} aria-hidden />}
        <svg viewBox="0 0 24 24" className="relative size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => setVoice(!p.voice)}
        className={`size-8 rounded-full grid place-items-center ${p.voice ? "text-cobalt" : "text-faint hover:text-muted"}`}
        title={p.voice ? "The pilot speaks its answers. Click to only show them" : "Hear the pilot's answers out loud"}
        aria-label={p.voice ? "Mute the pilot" : "Hear the pilot"}
        aria-pressed={p.voice}
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M11 5 6 9H3v6h3l5 4V5Z" />
          {p.voice ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /> : <path d="m16 9 5 6M21 9l-5 6" />}
        </svg>
      </button>
      <button type="button" onClick={() => setOpen((o) => !o)} className="hidden lg:flex flex-col items-start w-[220px] min-w-0 text-left px-1" title="The conversation with the pilot">
        <span className={`text-[11px] ${p.mic === "error" ? "text-red" : "text-muted"} truncate max-w-full`}>{status || "Pilot"}</span>
        <span className="text-[12px] text-ink truncate max-w-full">{last?.text ?? (p.running ? "Ready" : "Press the microphone and talk")}</span>
      </button>
      <button type="button" onClick={() => setOpen((o) => !o)} className="lg:hidden text-[12px] text-muted px-1" aria-label="The conversation with the pilot">
        ▾
      </button>
      {open && (
        <div className="absolute left-2 top-full mt-1 z-40 w-[440px] max-w-[92vw] rounded-lg border border-line bg-panel shadow-xl flex flex-col max-h-[70vh]">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-line text-[12px] text-muted">
            <span className="font-medium text-ink">Pilot</span>
            <span className="truncate">{status}</span>
            <button type="button" onClick={() => void goTerminal()} className="ml-auto text-cobalt hover:underline" disabled={!p.running}>
              Its terminal
            </button>
          </div>
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-line text-[12px] text-muted">
            <span>Microphone</span>
            <select
              value={localStorage.getItem("pilot.mic") ?? ""}
              onChange={(e) => pickMicrophone(e.target.value)}
              className="flex-1 min-w-0 rounded border border-line bg-ground px-1 py-0.5 text-[12px] text-ink"
            >
              <option value="">The system's default{p.device && !localStorage.getItem("pilot.mic") ? ` (${p.device})` : ""}</option>
              {mics.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <span className="w-16 h-1.5 rounded bg-ground overflow-hidden" title="How loud the microphone hears you">
              <span className="block h-full bg-green" style={{ width: `${Math.round(p.level * 100)}%` }} />
            </span>
          </div>
          <div ref={list} className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 text-[13px]">
            {!p.lines.length && <div className="text-muted">Say what you want done: a ticket to make, a terminal to answer, what's waiting on you. It works through workers in their own worktrees and asks you when it's your call.</div>}
            {p.lines.map((l) => (
              <div key={`${l.at}-${l.who}`} className={l.who === "you" ? "text-right" : ""}>
                <span className={`inline-block max-w-[90%] rounded-md px-2 py-1 ${l.who === "you" ? "bg-cobalt-soft text-ink" : l.who === "pilot" ? "bg-ground text-ink" : "text-faint text-[12px]"}`}>{l.text}</span>
              </div>
            ))}
          </div>
          <form
            className="flex gap-2 p-2 border-t border-line"
            onSubmit={(e) => {
              e.preventDefault();
              const t = draft;
              setDraft("");
              void tellPilot(t);
            }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Or type it" className="flex-1 min-w-0 rounded-md border border-line bg-ground px-2 py-1 text-[13px]" />
            <button type="submit" className="rounded-md bg-cobalt text-white px-3 text-[13px]" disabled={!draft.trim()}>
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
