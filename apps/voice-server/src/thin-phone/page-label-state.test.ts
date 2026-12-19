import { expect, test } from "bun:test";

import { PageLabelState } from "./page-label-state";
import type { Piece } from "./page-rules";

const piece = (first: number): Piece => ({
  breaks: [],
  end: 100,
  first,
  last: first + 1,
  runs: [],
  span: first,
  start: 0,
});

test("voice-a-polish-page-state: worker changes release open streams without losing completed late pieces", () => {
  const state = new PageLabelState();
  state.openPiece("a", 1);
  state.holdOpen("a", { life: 1, piece: piece(1) });
  state.holdOpen("b", { life: 1, piece: piece(3) });
  const completed = new Map();
  state.retryLate("a", completed);
  expect(state.openPiece("a", 1)).toEqual(piece(1));
  expect(state.openPiece("b", 2)).toBeUndefined();
  expect(state.snapshot("a")).toBeUndefined();
  expect(state.completedLate("a")).toBe(completed);
  state.commitLate("a");
  expect(state.completedLate("a")).toBeUndefined();
});

test("voice-a-polish-page-state: a refused continuation restores its stream; completion releases only its source", () => {
  const state = new PageLabelState();
  state.openPiece("a", 1);
  const held = { life: 1, piece: piece(1) };
  state.holdOpen("a", held);
  state.holdOpen("b", { life: 1, piece: piece(3) });
  state.releaseOpen("a");
  state.restoreOpen("a", held, 1);
  expect(state.openPiece("a", 1)).toBe(held.piece);
  state.releaseOpen("a");
  expect(state.snapshot("a")).toBeUndefined();
  expect(state.openPiece("b", 1)).toEqual(piece(3));
});
