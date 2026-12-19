import { expect, test } from "bun:test";

import type { FactCheckAnswer } from "../../records/fact-check-answer";
import { answeredFactCheckCorrections } from "../corrections/corrections";
import { latestBy } from "./appended-reads";

test("a claim he rated false or partly is hidden as wrong, with his why, until an undo or a later answer takes it back", () => {
  const at = "2026-10-19T08:00:00Z";
  const rate = (
    claim: string,
    answer: FactCheckAnswer["answer"],
    note?: string
  ) => ({ answer, at, note, ref: claim, schemaVersion: 1 }) as FactCheckAnswer;
  const wrong = answeredFactCheckCorrections(
    latestBy(
      [
        rate("obs_a", "false"),
        rate("obs_b", "false"),
        rate("obs_b", null),
        rate("obs_c", "false"),
        rate("obs_c", "true"),
        rate("ep_d", "skip"),
        rate("ep_e", "false"),
        rate("obs_f", "partly", "it was Tuesday, not Monday"),
      ],
      (r) => r.ref
    )
  );
  expect(
    wrong.flatMap((c) => (c.kind === "wrong" ? c.observations : []))
  ).toEqual(["obs_a", "ep_e", "obs_f"]);
  expect(wrong.map((c) => c.note)).toEqual([
    "rated false",
    "rated false",
    "rated partly: it was Tuesday, not Monday",
  ]);
});
