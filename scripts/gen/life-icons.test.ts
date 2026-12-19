import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { LIFE_ICONS_SWIFT, lifeIconsSwift, pathsOf } from "./life-icons";

const DRAWN = /^[MLHVCQAZ0-9. -]+$/;

test("the phone's icon drawings are fresh: `bun scripts/gen/life-icons.ts` after a key or Lucide changes", () => {
  expect(readFileSync(LIFE_ICONS_SWIFT, "utf8")).toBe(lifeIconsSwift());
});

test("every shape becomes an absolute path the phone draws (M L H V C Q A Z)", () => {
  const svg =
    '<path d="m2 2 l1 1 s1 1 2 2 t1 1"/><circle cx="5" cy="5" r="1"/><rect x="1" y="1" width="4" height="2" rx="1"/><line x1="0" y1="0" x2="3" y2="3"/><polyline points="1 1 2 2"/>';
  const paths = pathsOf(svg);
  expect(paths).toHaveLength(5);
  for (const d of paths) {
    expect(d).toMatch(DRAWN);
  }
});
