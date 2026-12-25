import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { setSettings } from "../../core/settings";
import { dayNow, dayStart } from "../../memory/time/zone-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { keepScreenWords } from "../../sources/screen/screen-words";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readScreenWordsToday } from "./screen-words-today";

// What the phones' Settings draw of today's screen (`read_screen_words_today`), written from a made-up day.

const store = () => {
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${archiveDb("screen")}${end}`, { force: true });
  }
};
beforeAll(store);
afterAll(() => {
  store();
  setSettings({ screen: null });
});

test("screen-words-today: times, apps and titles, and never a word that was read", () => {
  setSettings({ screen: { excludedApps: ["Diary"], remembersWords: true } });
  const start = dayStart(dayNow()).getTime();
  const seen = [
    ["com.apple.mail", "Mail", "Keys for Saturday"],
    ["com.apple.iCal", "Calendar", "Week 46"],
    ["com.apple.mail", "Mail", "Ferry times"],
    ["com.apple.Safari", "Safari", "Boat hire on the lake"],
    ["com.apple.Safari", "Safari", "Alder cabin, by the lake"],
  ] as const;
  for (const [i, [app, appName, title]] of seen.entries()) {
    keepScreenWords(
      { app, appName, lines: ["Secret Marbeck line"], title },
      { dir: ARCHIVE, now: new Date(start + (i + 1) * 1000) }
    );
  }
  const said = readScreenWordsToday();
  expect(JSON.stringify(said)).not.toContain("Marbeck");
  // Each made-up second is drawn as an hour, so the phones' day strip has a day to draw.
  const at = (iso: string) =>
    new Date(
      Date.parse("2026-11-10T00:00:00.000Z") +
        (Date.parse(iso) - start) * 3600 * 2
    ).toISOString();
  expectWire("read_screen_words_today", {
    ...said,
    from: at(said.from),
    marks: said.marks.map((m) => ({ ...m, at: at(m.at) })),
  });
});
