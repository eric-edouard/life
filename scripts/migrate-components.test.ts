import { expect, test } from "bun:test";
import type { ShownKinds } from "../apps/design/src/catalog";
import shownKinds from "../docs/design/shown-kinds.json";

// docs/design/components.json became docs/design/shown-kinds.json (30 Nov 2026): each variation a design state, placed
// under the shown kind it draws or in `scenes`; a typed status became a `planned` note ("next", "waiting on <who>"),
// "designed" none. Every field of every variation and every leftOut reason must still be there, unchanged; a variation's
// parity row left with the board (2 Dec), so a state holds no such field (`docs/design/shown-kinds.json`).
const LAST = "7b063af8a";
const components = JSON.parse(
  Bun.spawnSync(["git", "show", `${LAST}:docs/design/components.json`], {
    cwd: import.meta.dir,
  }).stdout.toString()
);

const plannedOf = (status: string, on?: string) => {
  if (status === "waiting") {
    return `waiting on ${on}`;
  }
  return status === "designed" ? undefined : status;
};
/** An object as sorted JSON, its undefined fields dropped. */
const keyOf = (o: object) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(o)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
    )
  );

test("every variation field and every leftOut reason survives the migration", () => {
  const shown = shownKinds as ShownKinds;
  const before = components.groups
    .flatMap((g: { variations: object[] }) => g.variations)
    .map(
      ({
        on,
        row: _row,
        status,
        ...v
      }: {
        on?: string;
        row: string | null;
        status: string;
      }) => keyOf({ ...v, planned: plannedOf(status, on) })
    )
    .sort();
  const after = [
    ...Object.values(shown.entries).flatMap((e) => e.states ?? []),
    ...shown.scenes,
  ]
    .map(keyOf)
    .sort();
  expect(before.length).toBe(84);
  expect(after).toEqual(before);
  // No reason is lost; one may be added when a scene turns out to be drawn elsewhere (the edge states page's three,
  // 2 Dec, once the parity rows that covered them went).
  expect(shown.leftOut).toMatchObject(components.leftOut);
});
