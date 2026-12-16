import { assignToMe, canMove, isMine, moveTicket, statusConfig, statusesOf, tracker } from "./providers.ts";
import { getSettings } from "./settings.ts";

// The tracker kept in step with the work: a ticket an agent starts on moves to the start status (and to you, when
// nobody has it). Later steps, like review once a PR is up, are left to the tracker's own automations. A ticket only
// ever moves forward in the workflow's order, and never once it's done for the sprint, so a move made by hand is
// never undone.

const log = (what: string, e: unknown) => console.error(`ticket flow: ${what}:`, (e as Error).message);

export async function advance(key: string, to: string) {
  if (!to || !canMove()) return false;
  const [t] = await statusesOf([key], true);
  if (!t || t.status === to) return false;
  const cfg = statusConfig();
  const at = cfg.statusOrder.indexOf(t.status);
  const target = cfg.statusOrder.indexOf(to);
  if (target < 0 || (at >= 0 && at >= target) || cfg.doneStatuses.includes(t.status) || cfg.releasedStatuses.includes(t.status)) return false;
  await moveTicket(key, to);
  console.log(`ticket flow: ${key} ${t.status} → ${to}`);
  return true;
}

export function workStarted(key: string) {
  const s = getSettings().ticketFlow;
  if (!s.on || !tracker()) return;
  void (async () => {
    const [t] = await statusesOf([key]);
    if (t && !t.assignee && tracker()?.assignToMe) await assignToMe(key).catch((e) => log(`assigning ${key}`, e));
    if (!t || isMine(t) || !t.assignee) await advance(key, s.startStatus);
  })().catch((e) => log(`starting ${key}`, e));
}
