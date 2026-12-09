import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MatterNow } from "../records/matter-event";
import { MatterUpsert } from "../records/matter-version";
import { seedMatters } from "../test-data/test-matters";
import { NO_DELETIONS } from "./deletions";
import type { OwnerInstruction } from "./instructions";
import { reopenMatterVersion } from "./matters/matter-controls";
import { readOpenMattersIndexed } from "./matters/matter-index";
import { applyUpsert } from "./matters/matter-state";
import { readMattersNow } from "./matters/matter-store";
import { applyRuleToOpenMatters, oneCallOf } from "./rule-matches";

// A standing rule closes the open work it covers at once; the rest stays. Made-up suppliers and shops.

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-rule-matches-"));
  dirs.push(dir);
  return join(dir, "matter-log.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const matterOf = (n: number, title: string) => {
  const r = applyUpsert(
    undefined,
    MatterUpsert.parse({
      evidence: "strong",
      goal: `${title} is done`,
      impact: "low",
      matterKey: `m-${n}`,
      people: [],
      sources: [{ at: `2026-12-0${n}T08:00:00Z`, sourceRef: `msg:mail|m${n}` }],
      steps: [{ kind: "to_do", ref: `obs_00000000000${n}` }],
      title,
    }),
    { at: `2026-12-0${n}T09:00:00Z`, policyHash: "abcdef0123456789" }
  );
  if (!r.ok) {
    throw new Error("expected a matter");
  }
  return r.matter;
};

const rule = (effect: OwnerInstruction["effect"]): OwnerInstruction => ({
  at: "2026-12-05T09:00:00.000Z",
  effect,
  id: "ins_00000000000a",
  said: "Close and don't ask me about the shop's supplier orders, Noa does them",
  schemaVersion: 1,
  scope: "all",
  text: "The shop's supplier orders are Noa's",
});

test.each(["suppress", "out"] as const)(
  "supplier-suppression-replay: %s closes matching matters with its citation and respects Undo",
  async (effect) => {
    const file = tempFile();
    const [order1, rent, order2] = [
      matterOf(1, "Order tea from the supplier"),
      matterOf(2, "Pay the shop's rent"),
      matterOf(3, "Restock cups from the supplier"),
    ];
    for (const m of [order1, rent, order2]) {
      seedMatters([m], file);
    }
    const match = (_r: unknown, live: readonly MatterNow[]) =>
      Promise.resolve(live.filter((m) => m.id !== rent.id));
    const closed = await applyRuleToOpenMatters(rule(effect), {
      file,
      match,
    });
    expect(closed.map((c) => c.id).toSorted()).toEqual(
      [order1.id, order2.id].toSorted()
    );
    const after = new Map(
      readMattersNow(NO_DELETIONS, undefined, file).map((m) => [m.id, m])
    );
    expect(after.get(order1.id)?.state).toBe("dismissed");
    expect(after.get(order1.id)?.closingRefs).toEqual(["ins_00000000000a"]);
    expect(after.get(rent.id)?.state).toBe("open");

    // His Undo: the reopened matter is never closed by that rule again.
    reopenMatterVersion(order1.id, { file });
    const again = await applyRuleToOpenMatters(rule(effect), { file, match });
    expect(again).toEqual([]);
  }
);

test("only a suppress closes anything", async () => {
  const file = tempFile();
  seedMatters([matterOf(1, "Order tea from the supplier")], file);
  let asked = false;
  const match = () => {
    asked = true;
    return Promise.resolve([]);
  };
  expect(await applyRuleToOpenMatters(rule("catch"), { file, match })).toEqual(
    []
  );
  expect(asked).toBe(false);
});

test("a failed call closes nothing, and a rule scoped elsewhere never reaches the call", async () => {
  const file = tempFile();
  const tea = matterOf(1, "Order tea from the supplier");
  seedMatters([tea], file);
  const failing = () => Promise.reject(new Error("made-up outage"));
  expect(
    await applyRuleToOpenMatters(rule("suppress"), { file, match: failing })
  ).toEqual([]);
  let shown = -1;
  const count = (_r: unknown, live: readonly unknown[]) => {
    shown = live.length;
    return Promise.resolve([]);
  };
  await applyRuleToOpenMatters(
    { ...rule("suppress"), scope: "project:boat" },
    { file, match: count }
  );
  expect(shown).toBe(0);
  expect(readMattersNow(NO_DELETIONS, undefined, file)[0]?.state).toBe("open");
});

// Regression (the legacy matters step, 19 Nov handover "Seen, not fixed"): a size cap split the open matters a call sees.
test("no size cap splits the open matters: a long store goes in one call, short, or throws", () => {
  const file = tempFile();
  seedMatters(
    Array.from({ length: 60 }, (_, i) => ({
      ...matterOf((i % 9) + 1, "Renew the card"),
      id: `matter_${i.toString(16).padStart(12, "0")}`,
      sources: [
        {
          at: "2026-12-01T08:00:00Z",
          quote: "The renewal failed again, the card was declined.",
          sourceRef: "msg:mail|m1",
        },
      ],
    })),
    file
  );
  const many = readOpenMattersIndexed(NO_DELETIONS, file);
  const full = JSON.stringify(oneCallOf(many, 1e9)).length;
  expect(oneCallOf(many, full - 1)).toHaveLength(60);
  expect(() => oneCallOf(many, 10)).toThrow();
});
