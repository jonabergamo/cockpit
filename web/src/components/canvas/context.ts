import { createContext, useContext } from "react";
import type { CanvasInfo, CanvasRelay, RelayStatus } from "@cockpit/shared";

// what a card on the canvas can ask the board to do
export interface Actions {
  others: CanvasInfo[];
  bringUp: (node: string) => void;
  // text selected in a terminal, kept as a note beside its card, linked to it
  pin: (node: string, from: string, text: string) => void;
  // to the next terminal waiting on you, past this card
  nextWaiting: (after?: string) => void;
  // a terminal and all that's linked to it, to another workspace
  move: (term: string, to: string) => void;
  // the canvas is open on another screen too (the workspace it shows): a card and all that's linked to it can go to
  // the middle of what that one shows
  otherScreen?: string;
  toScreen: (node: string) => void;
  close: (term: string) => void;
  // put a terminal away without closing it, folding the cards linked to it into it; or take it back out
  archive: (node: string, on: boolean) => void;
  openTab: (term: string) => void;
  removeNote: (node: string) => void;
  removeCard: (node: string) => void;
  // a ticket whose work is over: its terminals closed and it and everything linked to it off the canvas
  closeTicket: (node: string) => void;
  removeEdge: (edge: string) => void;
  // the menu of what to open beside a card, in its folder, linked to it; anchored under the button that asked
  spawn: (node: string, anchor: DOMRect) => void;
  // a line between two terminals relaying turns, or not (null)
  setRelay: (edge: string, relay: CanvasRelay | null) => void;
  // a review line reviews together with another from the same terminal, or leaves its panel (null)
  joinPanel: (edge: string, other: string | null) => void;
  // what the agent at one end said last, handed to the one at the other, with what to do with it
  handOff: (edge: string, from: "source" | "target", ask: string) => Promise<void>;
  // everything a line carried, in a panel beside the canvas, to read or send again
  history: (edge: string) => void;
  // the terminal cards a note is the spec of, all at once; and the spec sent to each of them once, to start from
  setSpec: (note: string, cards: string[]) => void;
  sendSpec: (note: string) => Promise<{ sent: string[]; left: string[] }>;
  // a terminal was just started from a ticket card: it gets a changes card of its own once it's on the canvas
  started: (ticketNode: string, term: string) => void;
  // everything for working on a ticket at once: its agent, a reviewer on its turns, its changes and its runs
  // everything for working on a ticket: the team of its kind of work (the one it matches, or the one picked)
  setup: (ticketNode: string, kind?: string) => Promise<void>;
  fail: (e: unknown) => void;
  // how a card is doing, for the minimap: a ticket's CI, a runs card's latest runs
  tone: (node: string, tone?: CardTone) => void;
  // the shape of a recording's screen (width over height), for its card to fit it
  screenAspect: (run: string, ratio: number) => void;
  // a card you sized yourself following its content again
  fit: (node: string) => void;
}

export type CardTone = "fail" | "warn" | "running" | "pass";

export const ActionsCtx = createContext<Actions | null>(null);
export const useActions = () => useContext(ActionsCtx)!;

// what a line stands for, from the cards at its ends: a terminal working on a ticket, two terminals, a note, or a
// changes card showing the branch of what it's linked to
export type LinkKind = "work" | "talk" | "note" | "watch";
export interface LinkData extends Record<string, unknown> {
  kind: LinkKind;
  // drawn by cockpit, not by you: the terminal runs in the ticket's worktree
  auto?: boolean;
  // the terminal at one end is working right now
  live?: boolean;
  // between two terminals: passing turns along, how many so far, and what each end is called
  relay?: CanvasRelay;
  hops?: number;
  status?: RelayStatus;
  names?: [string, string];
  // a review line in a panel: the panel's letter, the same on all its lines
  panel?: string;
  // the other review lines from the same author: the reviewer each goes to, its panel's letter, and whether it's
  // in this line's panel
  peers?: { id: string; name: string; panel?: string; same: boolean }[];
  // a note to a terminal: the note is that terminal's spec
  spec?: boolean;
  // a relay line: the notes whose text goes along with each turn as the spec, by their first line
  specs?: string[];
}
