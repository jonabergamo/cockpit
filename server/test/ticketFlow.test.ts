import { beforeEach, describe, expect, it, vi } from "vitest";

const moved: [string, string][] = [];
let status = "To Do";
vi.mock("../src/providers.ts", () => ({
  canMove: () => true,
  statusConfig: () => ({ statusOrder: ["To Do", "In Progress", "Review", "Awaiting QA", "QA", "Done"], doneStatuses: ["Awaiting QA", "QA", "Done"], releasedStatuses: ["Done"], buckets: {} }),
  statusesOf: async (keys: string[]) => keys.map((key) => ({ key, status, summary: "" })),
  moveTicket: async (key: string, to: string) => void moved.push([key, to]),
  assignToMe: async () => {},
  isMine: () => true,
  tracker: () => ({}),
}));
const { advance } = await import("../src/ticketFlow.ts");

describe("ticket flow", () => {
  beforeEach(() => void (moved.length = 0));
  it("moves a ticket forward", async () => {
    status = "To Do";
    expect(await advance("KOI-1", "In Progress")).toBe(true);
    expect(moved).toEqual([["KOI-1", "In Progress"]]);
  });
  it("never moves one back", async () => {
    status = "Review";
    expect(await advance("KOI-1", "In Progress")).toBe(false);
  });
  it("leaves one done for the sprint where it is", async () => {
    status = "Awaiting QA";
    expect(await advance("KOI-1", "Review")).toBe(false);
    status = "QA";
    expect(await advance("KOI-1", "Done")).toBe(false);
  });
  it("does nothing without a status to move to", async () => {
    status = "To Do";
    expect(await advance("KOI-1", "")).toBe(false);
    expect(await advance("KOI-1", "Nowhere")).toBe(false);
    expect(moved).toEqual([]);
  });
});
