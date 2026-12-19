import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { Glob } from "bun";

// Matters' public reads: outside `memory/matters/` (and test support), production code reads matters through their
// domain reads, never the index, its schema or the fold: only the index's path (`MATTER_INDEX`, the derived stores' list).
// The agent service's store step reads `projectMatterLog`: migration code.
const SERVER = join(import.meta.dir, "../..");
const IMPORT =
  /import\s*(?:type\s*)?\{(?<names>[^}]*)\}\s*from\s*"(?<from>[^"]+)"/gu;
const INSIDES = /\/matters\/matter-index(?:-schema)?$/u;
const FOLD = new Set([
  "emptyMatterFold",
  "foldMatterEvents",
  "projectMatterEvents",
  "readMatterLog",
]);
const ALLOWED = ["memory/matters/", "test-data/"];

/** Whether `text` imports the matter index (beyond its path), its schema or a fold export. */
const isReachingInsides = (text: string): boolean =>
  [...text.matchAll(IMPORT)].some((m) => {
    const from = m.groups?.from ?? "";
    const names = (m.groups?.names ?? "")
      .split(",")
      .map((n) => n.trim().split(" ")[0] ?? "")
      .filter(Boolean);
    return (
      (INSIDES.test(from) && names.some((n) => n !== "MATTER_INDEX")) ||
      (from.endsWith("/matter-events") && names.some((n) => FOLD.has(n)))
    );
  });

const reachingFiles = async (): Promise<string[]> => {
  const found: string[] = [];
  const sources = new Glob("**/*.ts");
  for await (const path of sources.scan(SERVER)) {
    const isOutside = !(
      path.endsWith(".test.ts") || ALLOWED.some((a) => path.startsWith(a))
    );
    if (
      isOutside &&
      isReachingInsides(await Bun.file(join(SERVER, path)).text())
    ) {
      found.push(path);
    }
  }
  return found;
};

describe("matter public reads", () => {
  it("matter-public-reads-only: nothing outside memory/matters imports the matter index, its schema or the fold", async () => {
    expect(await reachingFiles()).toStrictEqual([]);
  });

  it("matter-public-reads-only fixture: an import of the index or the fold is caught", () => {
    expect(
      [
        'import { syncAndRead } from "../memory/matters/matter-index";',
        'import { foldMatterEvents } from "../memory/matters/matter-events";',
        'import { isOpenMatter } from "../memory/matters/matter-events";',
        'import { MATTER_INDEX } from "./matters/matter-index";',
      ].map(isReachingInsides)
    ).toStrictEqual([true, true, false, false]);
  });
});
