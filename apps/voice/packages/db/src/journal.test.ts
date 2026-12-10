// Drizzle runs a migration only if its journal `when` is after the last one applied: two branches once both took
// index 38, and production would have skipped one silently. Every file is in the journal, `when` strictly rising.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { MIGRATIONS } from "./index";

const journalProblems = (
  entries: { tag: string; when: number }[],
  files: string[]
) => ({
  absent: entries
    .filter((e) => !files.includes(`${e.tag}.sql`))
    .map((e) => e.tag),
  missing: files.filter(
    (file) => !entries.some((e) => `${e.tag}.sql` === file)
  ),
  unordered: entries
    .filter((e, i) => i > 0 && e.when <= (entries[i - 1]?.when ?? 0))
    .map((e) => e.tag),
});
test("the real journal validator rejects missing files and unordered timestamps", async () => {
  const { entries } = await Bun.file(
    join(MIGRATIONS, "meta/_journal.json")
  ).json();
  const files = [...new Bun.Glob("*.sql").scanSync(MIGRATIONS)];
  expect(journalProblems(entries, files)).toEqual({
    absent: [],
    missing: [],
    unordered: [],
  });
  expect(
    journalProblems(
      [
        { tag: "a", when: 2 },
        { tag: "b", when: 1 },
      ],
      ["a.sql", "extra.sql"]
    )
  ).toEqual({ absent: ["b"], missing: ["extra.sql"], unordered: ["b"] });
});
