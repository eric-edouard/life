import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { matterOpsOf } from "../matters/matter-catch";
import { readUnmergedMattersIndexed } from "../matters/matter-index-reads";
import { applyInstruction } from "./apply-instruction";
import { INSTRUCTIONS, instructionsNow } from "./instructions";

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
  const seed: MatterSeed = {
    at: "2026-12-01T09:00:00Z",
    goal: `${title} is done`,
    id: "matter_000000002001",
    impact: "low",
    matterKey: "m-1",
    primary: { at: "2026-12-01T08:00:00Z", ref: "msg:mail|m1" },
    steps: [{ kind: "to_do", ref: "obs_000000000001" }],
    title,
  };
  seedMatterEvents([seed], file);
  return { file, id: seed.id };
};

const said = "Do nothing about the supplier's orders";

test("case instruction-out-reaches-open-matters-from-every-door: an `out` line is kept and closes the open matter it covers", async () => {
  const { file, id } = openMatterIn("Order tea from the supplier");
  const done = await applyInstruction(
    { effect: "out", said, scope: "all", text: "Supplier orders: nothing" },
    {
      ...matterOpsOf(undefined, file),
      match: (_r, live) => Promise.resolve([...live]),
    }
  );
  expect(done.closed.map((c) => c.id)).toEqual([id]);
  expect(instructionsNow().map((i) => i.id)).toEqual([done.line.id]);
  expect(
    readUnmergedMattersIndexed(NO_DELETIONS, file).find((m) => m.id === id)
      ?.closed?.ending
  ).toBe("dropped");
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
    { ...matterOpsOf(undefined, file), match: never }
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
    { ...matterOpsOf(undefined, file), match: never }
  );
  expect([ended.closed, calls]).toEqual([[], 0]);
  expect(instructionsNow()).toEqual([]);
  expect(
    readUnmergedMattersIndexed(NO_DELETIONS, file).find((m) => m.id === id)
      ?.lifecycle
  ).toBe("open");
});
