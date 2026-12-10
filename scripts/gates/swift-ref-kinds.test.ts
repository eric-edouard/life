import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The phone and the Macs tell a ref's kind by one reader, `LifeRef` (and the page it opens by `LifeRefPage`): a bare
// prefix check elsewhere misses the kinds the grammar folds in (`entry_` opens a matter, `matter_…/thread` is none).
const READERS = [
  "apps/voice/apps/ios/LifeWire/Sources/LifeWire/Models/LifeRef.swift",
  "apps/voice/apps/ios/LifeWire/Sources/LifeWire/Cards/ThreadCard.swift",
];
const ROOT = join(import.meta.dir, "../..");
const BARE = /hasPrefix\("(matter_|person:)"\)/;

test("no Swift source tells a matter or a person by a bare prefix outside LifeRef", async () => {
  const files = (await Bun.$`git ls-files 'apps/**/*.swift'`.cwd(ROOT).text())
    .split("\n")
    .filter((file) => file && !READERS.includes(file));
  const hits = files.filter((file) =>
    BARE.test(readFileSync(join(ROOT, file), "utf8"))
  );
  expect(hits).toEqual([]);
});
