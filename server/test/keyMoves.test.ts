import { beforeEach, describe, expect, it } from "vitest";
import "../src/canvas.ts";
import { db } from "../src/db.ts";
import { currentKeys, learnMoves } from "../src/keyMoves.ts";
import { movedKey, setKeyMoves, ticketOf } from "../src/util.ts";

beforeEach(() => {
  db.exec("delete from key_moves; delete from links; delete from canvas_nodes");
  setKeyMoves([]);
});

describe("tickets whose project moved", () => {
  it("learns a move from a key answered under another prefix, and reads old keys as new", () => {
    learnMoves(["APP-6721"], [{ key: "KOI-6721" }]);
    expect(movedKey("APP-6721")).toBe("KOI-6721");
    expect(ticketOf("APP-6721-recommendations")).toBe("KOI-6721");
    expect(currentKeys(["APP-1", "KOI-1", "SUP-2"])).toEqual(["KOI-1", "SUP-2"]);
  });

  it("ignores answers under the same key or another number", () => {
    learnMoves(["APP-1", "APP-2"], [{ key: "APP-1" }, { key: "KOI-3" }]);
    expect(movedKey("APP-1")).toBe("APP-1");
  });

  it("moves canvas cards and worktree links saved under the old key", () => {
    db.prepare("insert into canvas_nodes (id, canvas, kind, ref, x, y, w, h, created_at) values ('n1', 'c', 'ticket', 'APP-6721', 0, 0, 1, 1, 0)").run();
    db.prepare("insert into links (ticket, worktree) values ('APP-6721', '/w')").run();
    learnMoves(["APP-6721"], [{ key: "KOI-6721" }]);
    expect(db.prepare("select ref from canvas_nodes where id = 'n1'").pluck().get()).toBe("KOI-6721");
    expect(db.prepare("select ticket from links").pluck().get()).toBe("KOI-6721");
  });
});
