import { expect, test } from "bun:test";
import { shownKindsOf } from "./migrate-components";

// components.json as it stood when it was migrated: every field of every variation and every leftOut reason must come
// back from shown-kinds.json's states, unchanged.
const LAST = "7b063af8a";
const components = JSON.parse(
  Bun.spawnSync(["git", "show", `${LAST}:docs/design/components.json`], {
    cwd: import.meta.dir,
  }).stdout.toString()
);

test("every variation field and every leftOut reason survives the migration", () => {
  const shown = shownKindsOf(components);
  const back = shown.entries.map((e) => ({
    name: e.title,
    variations: e.states.map(({ parityRow, planned, ...s }) => ({
      ...s,
      row: parityRow,
      ...(planned?.startsWith("waiting on ")
        ? { on: planned.slice("waiting on ".length), status: "waiting" }
        : { status: planned ?? "designed" }),
    })),
  }));
  expect(components.groups.length).toBe(18);
  expect(back).toEqual(components.groups);
  expect(shown.leftOut).toEqual(components.leftOut);
});
