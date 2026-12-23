import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";

import { swiftCodeOf } from "./gate-source.test";

// Only a row named More opens a More page. Anything else lands on the thing it names (the owner, 23 Dec 2026: Unlock
// "still redirects me to more").

const APP = join(import.meta.dir, "../../apps/ios/Life");
const ROW = "SettingsRowButton(";
const TO_MORE = /\.more\(/g;
/** Not a tap: the page's own switch, or a comparison with a setting's home. */
const NOT_A_TAP = /(?:\bcase |== )$/;
const MORE_ROW = /^\s*title: "More",[^{}]*\)\s*\{\s*door\.openSettings\($/;

const strayMoreIn = (text: string) =>
  [...text.matchAll(TO_MORE)]
    .map((found) => text.slice(0, found.index))
    .filter((before) => !NOT_A_TAP.test(before))
    .filter(
      (before) =>
        !MORE_ROW.test(before.slice(before.lastIndexOf(ROW) + ROW.length))
    )
    .map((before) => before.split("\n").length);

test("a tap that opens More is recognised unless its row is named More", () => {
  const row = (title: string) =>
    `SettingsRowButton(title: "${title}", detail: "a", id: AID.x(y)) { door.openSettings(.more(.phone)) }`;
  expect(strayMoreIn(row("More"))).toEqual([]);
  expect(strayMoreIn(row("Unlock"))).toEqual([1]);
  expect(strayMoreIn("else { door.openSettings(.more(.computer)) }")).toEqual([
    1,
  ]);
  expect(strayMoreIn("door?.open(.settingsPage(.more(.pendant)))")).toEqual([
    1,
  ]);
  expect(strayMoreIn("case .more(let area): Page(area)")).toEqual([]);
});

test("nothing but a row named More opens a More page", () => {
  const stray = [...new Glob("**/*.swift").scanSync(APP)].flatMap((file) =>
    strayMoreIn(swiftCodeOf(readFileSync(join(APP, file), "utf8"))).map(
      (line) => `${file}:${line}`
    )
  );
  expect(stray).toEqual([]);
});

test("no tap that opens a step on the computer drops why it didn't", () => {
  const silent = [...new Glob("**/*.swift").scanSync(APP)].filter((file) =>
    /_ = await \w+\.openMacSetupStep\(/.test(
      swiftCodeOf(readFileSync(join(APP, file), "utf8"))
    )
  );
  expect(silent).toEqual([]);
});
