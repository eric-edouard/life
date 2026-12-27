import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import { setSettings, settings } from "../../core/settings";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import {
  isEmptySearchResult,
  isSpelledIn,
  SCREEN_HINT_FILE,
  searchFor,
} from "./search-worker";

afterEach(() => {
  rmSync(archiveDb("screen"), { force: true });
  rmSync(SCREEN_HINT_FILE, { force: true });
});

test("a spelling counts only where a row shows it, never where its text is redacted", () => {
  const row = { snippet: "The key is [redacted]", title: "Flat papers" };
  expect(isSpelledIn("marbeck", [row])).toBe(false);
  expect(isSpelledIn("marbeck", [row, { ...row, title: "Marbeck flat" }])).toBe(
    true
  );
});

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

test("screen-discovery-hint: fires once on an empty search when remembersWords is unset, never on chat hits or when already set", async () => {
  expect(isEmptySearchResult("Chats and notes:\n(nothing found)")).toBe(true);
  expect(
    isEmptySearchResult("Chats and notes:\n## Tamsin\n10:00 Tamsin: hello")
  ).toBe(false);

  const prev = settings().screen;
  setSettings({ screen: null });
  try {
    const first = await searchFor({
      range: {},
      seesScreen: true,
      words: "zyxwvut_nonexistent_token",
    });
    expect(first).toContain('"Remember the screen" is not turned on yet');
    // Second empty search does not repeat the offer.
    const second = await searchFor({
      range: {},
      seesScreen: true,
      words: "zyxwvut_nonexistent_token",
    });
    expect(second).not.toContain('"Remember the screen" is not turned on yet');

    // Explicitly set false suppresses even if hint file is absent.
    rmSync(SCREEN_HINT_FILE, { force: true });
    setSettings({ screen: { remembersWords: false } });
    const optedOut = await searchFor({
      range: {},
      seesScreen: true,
      words: "zyxwvut_nonexistent_token",
    });
    expect(optedOut).not.toContain(
      '"Remember the screen" is not turned on yet'
    );
  } finally {
    setSettings({ screen: prev ?? null });
  }
});
