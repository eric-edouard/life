import { expect, test } from "bun:test";

import type { ProcessingStep } from "@life/server/src/host/night/processing-steps";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";

// G10 (`memory.scale.night-work`): every memory- or add-on-owned night step states what it reads per night at ten
// years of data (`perNight`, one sentence). B-HOST's and B-MATTERS' rows are theirs, and stay out of this list.

/** The night steps memory and the add-ons own. */
const MEMORY_NIGHT_STEPS = new Set([
  "appointments",
  "closeness",
  "communication-styles",
  "contact-people",
  "conversation-summaries",
  "day-records",
  "episodes",
  "exchange-counts",
  "exchange-reads",
  "extract",
  "gather",
  "histories",
  "index",
  "learned-skills",
  "mentions",
  "pages",
  "personas",
  "project-situations",
  "recorded-days",
  "situations",
  "units",
  "voice-naming",
]);

/** The memory night steps with no `perNight` sentence. */
const unstatedOf = (
  steps: readonly Pick<ProcessingStep, "inNight" | "name" | "perNight">[]
) =>
  steps
    .filter((s) => s.inNight === true && MEMORY_NIGHT_STEPS.has(s.name))
    .filter((s) => (s.perNight?.trim() ?? "") === "")
    .map((s) => s.name);

test("night-cursors: every memory night step states what it reads per night at ten years", () => {
  expect(unstatedOf(PROCESSING_STEPS)).toEqual([]);
  // Each listed step is a real night step (a renamed one leaves no stale name behind).
  const night: ReadonlySet<string> = new Set(
    PROCESSING_STEPS.filter((s) => s.inNight === true).map((s) => s.name)
  );
  expect([...MEMORY_NIGHT_STEPS].filter((n) => !night.has(n))).toEqual([]);
});

test("night-cursors: a memory night step without its sentence fails", () => {
  expect(
    unstatedOf([
      { inNight: true, name: "closeness" },
      { inNight: true, name: "mentions", perNight: " " },
      { inNight: true, name: "exchange-counts", perNight: "Its months." },
    ])
  ).toEqual(["closeness", "mentions"]);
});
