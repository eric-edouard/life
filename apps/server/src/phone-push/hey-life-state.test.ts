import { expect, test } from "bun:test";

import { heyLifeStateOf } from "./hey-life-state";

test("heyLifeStateOf shapes asked, answered firstLine, entryEnded line and answering step within push limits", () => {
  const wakeStart = "2026-10-19T10:00:00.000Z";
  expect(
    heyLifeStateOf({
      asked: "  water  plants  ",
      phase: { answer: "Done.\nSecond line", entry: 4, kind: "answered" },
      wakeStart,
    })
  ).toEqual({
    asked: "water plants",
    phase: { answered: { entry: 4, firstLine: "Done." } },
    wakeStart,
  });
  expect(
    heyLifeStateOf({
      asked: "   ",
      phase: {
        canContinue: true,
        entry: 5,
        kind: "entryEnded",
        text: "  Stopped  ",
      },
      wakeStart,
    })
  ).toEqual({
    phase: {
      entryEnded: { canContinue: true, entry: 5, line: "Stopped" },
    },
    wakeStart,
  });
  const longStep = "a ".repeat(200);
  const answering = heyLifeStateOf({
    phase: { entry: 6, kind: "answering", step: longStep },
    wakeStart,
  });
  expect(
    "answering" in answering.phase && answering.phase.answering.step
  ).toBeString();
  expect(
    "answering" in answering.phase
      ? (answering.phase.answering.step?.length ?? 0)
      : 0
  ).toBeLessThanOrEqual(300);
  expect(
    heyLifeStateOf({
      phase: { entry: 7, kind: "answering" },
      wakeStart,
    })
  ).toEqual({
    phase: { answering: { entry: 7 } },
    wakeStart,
  });
});
