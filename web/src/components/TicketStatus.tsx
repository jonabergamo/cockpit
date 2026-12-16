import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useSaveSettings, useSettings } from "../lib/cost";
import { StatusTag } from "./ui";

export const useTicketStatuses = () => useQuery({ queryKey: ["ticket-statuses"], queryFn: () => api.get<{ canMove: boolean; statuses: string[] }>("/tickets/statuses"), staleTime: 10 * 60_000 });

// A ticket's status, which moves it in the tracker when picked from, if the tracker can move tickets
export function TicketStatus({ ticket: t }: { ticket: { key: string; status: string; statusCategory?: string } }) {
  const qc = useQueryClient();
  const st = useTicketStatuses().data;
  const move = useMutation({
    mutationFn: (status: string) => api.post(`/tickets/${encodeURIComponent(t.key)}/status`, { status }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["tickets"] });
      void qc.invalidateQueries({ queryKey: ["ticket-lookup", t.key] });
    },
  });
  if (!st?.canMove || !st.statuses.length) return <StatusTag status={t.status} category={t.statusCategory} />;
  const shown = move.isPending && move.variables ? move.variables : t.status;
  return (
    <span className={`nodrag relative inline-flex items-center ${move.isPending ? "animate-pulse" : ""}`} title={move.error ? `Couldn't move it: ${(move.error as Error).message}` : "Move it in the tracker"}>
      <StatusTag status={`${shown} ▾`} category={shown === t.status ? t.statusCategory : undefined} />
      {move.error && <span className="ml-1 text-red text-[11px]">!</span>}
      <select value={t.status} disabled={move.isPending} onChange={(e) => e.target.value !== t.status && move.mutate(e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" aria-label={`Status of ${t.key}`}>
        {!st.statuses.includes(t.status) && <option value={t.status}>{t.status}</option>}
        {st.statuses.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </span>
  );
}

// Settings: the tracker moved on by the work itself, when the tracker can move tickets
export function TicketFlowSection() {
  const st = useTicketStatuses().data;
  const settings = useSettings().data?.settings;
  const save = useSaveSettings();
  if (!st?.canMove || !settings) return null;
  const f = settings.ticketFlow;
  const pick = (label: string, value: string, set: (v: string) => void) => (
    <label className="flex items-center gap-2 text-[13px]">
      <span className="w-56 text-muted">{label}</span>
      <select value={value} disabled={!f.on} onChange={(e) => set(e.target.value)} className="h-7 rounded border border-line bg-raised px-1">
        <option value="">Leave it</option>
        {st.statuses.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="bg-panel border border-line rounded-lg p-4 space-y-3">
      <div>
        <h2 className="font-semibold">Tickets in the tracker</h2>
        <p className="text-[13px] text-muted mt-0.5">Move your tickets on as the work goes, only ever forward. A ticket done for the sprint stays where it is.</p>
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={f.on} onChange={(e) => void save({ ticketFlow: { ...f, on: e.target.checked } })} />
        Move tickets in the tracker on their own
      </label>
      {pick("When an agent starts on one", f.startStatus, (v) => void save({ ticketFlow: { ...f, startStatus: v } }))}
      {pick("When its PR is ready for review", f.prStatus, (v) => void save({ ticketFlow: { ...f, prStatus: v } }))}
      <p className="text-[12px] text-faint">Starting on a ticket nobody has also assigns it to you. The status on a ticket card or on Tickets moves it by hand.</p>
    </section>
  );
}
