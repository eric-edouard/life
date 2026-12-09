import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MatterUpsert } from "../records/matter-version";
import { seedMatters } from "../test-data/test-matters";
import { applyInstruction } from "./apply-instruction";
import { NO_DELETIONS } from "./deletions";
import { INSTRUCTIONS, instructionsNow } from "./instructions";
import { applyUpsert } from "./matters/matter-state";
import { readMattersNow } from "./matters/matter-store";

// The one way an instruction comes in: kept, then applied to the open work at once. Made-up shops and suppliers.

const dirs: string[] = [];
afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const openMatterIn = (title: string) => {
  const dir = mkdtempSync(join(tmpdir(), "life-apply-instruction-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const r = applyUpsert(
    undefined,
    MatterUpsert.parse({
      evidence: "strong",
      goal: `${title} is done`,
      impact: "low",
      matterKey: "m-1",
      people: [],
      sources: [{ at: "2026-12-01T08:00:00Z", sourceRef: "msg:mail|m1" }],
      steps: [{ kind: "to_do", ref: "obs_000000000001" }],
      title,
    }),
    { at: "2026-12-01T09:00:00Z", policyHash: "abcdef0123456789" }
  );
  if (!r.ok) {
    throw new Error("expected a matter");
  }
  seedMatters([r.matter], file);
  return { file, id: r.matter.id };
};

const said = "Do nothing about the supplier's orders";

test("case instruction-out-reaches-open-matters-from-every-door: an `out` line is kept and closes the open matter it covers", async () => {
  const { file, id } = openMatterIn("Order tea from the supplier");
  const done = await applyInstruction(
    { effect: "out", said, scope: "all", text: "Supplier orders: nothing" },
    { file, match: (_r, live) => Promise.resolve([...live]) }
  );
  expect(done.closed.map((c) => c.id)).toEqual([id]);
  expect(instructionsNow().map((i) => i.id)).toEqual([done.line.id]);
  expect(
    readMattersNow(NO_DELETIONS, undefined, file).find((m) => m.id === id)
      ?.state
  ).toBe("dismissed");
});

test("no model runs on save for an effect that closes nothing, nor for a line already ended", async () => {
  const { file, id } = openMatterIn("Restock cups");
  let calls = 0;
  const never = () => {
    calls += 1;
    return Promise.resolve([]);
  };
  const tapped = await applyInstruction(
    {
      effect: "interrupt",
      said: "Sam: interrupt me",
      scope: "all",
      text: "Sam: interrupt me",
      via: "tap",
    },
    { file, match: never }
  );
  expect([tapped.closed, tapped.line.via]).toEqual([[], "tap"]);
  const ended = await applyInstruction(
    {
      effect: "out",
      replaces: tapped.line.id,
      said,
      scope: "all",
      text: "Supplier orders: nothing",
      until: "2020-01-01T00:00:00.000Z",
    },
    { file, match: never }
  );
  expect([ended.closed, calls]).toEqual([[], 0]);
  expect(instructionsNow()).toEqual([]);
  expect(
    readMattersNow(NO_DELETIONS, undefined, file).find((m) => m.id === id)
      ?.state
  ).toBe("open");
});
