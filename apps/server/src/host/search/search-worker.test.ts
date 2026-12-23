import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { searchFor } from "./search-worker";

afterEach(() => rmSync(archiveDb("screen"), { force: true }));

test("screen-words-damaged: a screen store that can't be read costs its own section, never the rest of the answer", async () => {
  const ask = { range: {}, words: "marbeck lease" };
  const rest = await searchFor(ask);
  mkdirSync(ARCHIVE, { recursive: true });
  writeFileSync(archiveDb("screen"), "not a database ".repeat(400));
  const found = await searchFor({ ...ask, seesScreen: true });
  expect(found).toStartWith(rest);
  expect(found).toContain(
    "(what was seen on the owner's screen is unavailable, so this search did not look there: "
  );
  expect(await searchFor(ask)).toBe(rest);
});
