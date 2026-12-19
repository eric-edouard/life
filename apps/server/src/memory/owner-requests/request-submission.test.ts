import { expect, test } from "bun:test";

import { Option } from "./request-submission";

// Case agent-skip-option-answers: an option of Life's whose id was the phone's own Skip pill's ("skip") was taken for
// Skip, and his answer never left the phone. The phone's pills are under `life.`, which Life refuses in an option's id,
// so the two never meet from either side.
test("agent-skip-option-answers: an option's id is never under life., the phone's own pills' ids", () => {
  expect(Option.safeParse({ id: "skip", label: "I have a copy" }).success).toBe(
    true
  );
  for (const id of ["life.skip", "life.done-picks", "life.guess"]) {
    expect(Option.safeParse({ id, label: "Skip it" }).success).toBe(false);
  }
});
