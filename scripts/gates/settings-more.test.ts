import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";

import { swiftCodeOf } from "./gate-source.test";

// Only a row named for an area's named place opens it. Anything else lands on the thing it names (the owner,
// 23 Dec 2026: Unlock "still redirects me to more").

const APP = join(import.meta.dir, "../../apps/ios/Life");
const ROW = "SettingsRowButton(";
const TO_MORE = /\.more\(/g;
/** Not a tap: the page's own switch, or a comparison with a setting's home. */
const NOT_A_TAP = /(?:\bcase |== )$/;
const PLACE_ROW =
  /^\s*title: area\.placeTitle,[^{}]*(?:\)\s*|zooming:\s*)\{\s*door\.openSettings\($/;
/** Search's line for it. */
const PLACE_FOUND = /\bpage\(area\.placeTitle, area, $/;

const strayMoreIn = (text: string) =>
  [...text.matchAll(TO_MORE)]
    .map((found) => text.slice(0, found.index))
    .filter((before) => !NOT_A_TAP.test(before))
    .filter(
      (before) =>
        !PLACE_FOUND.test(before) &&
        !PLACE_ROW.test(before.slice(before.lastIndexOf(ROW) + ROW.length))
    )
    .map((before) => before.split("\n").length);

test("a tap that opens a named place is recognised unless its row carries its name", () => {
  const row = (title: string) =>
    `SettingsRowButton(title: ${title}, detail: "a", id: AID.x(y)) { door.openSettings(.more(.phone)) }`;
  const zoomingRow = (title: string) =>
    `SettingsRowButton(title: ${title}, detail: "a", id: AID.x(y), zooming: { door.openSettings(.more(.phone), zoomFrom: $0) })`;
  expect(strayMoreIn(row("area.placeTitle"))).toEqual([]);
  expect(strayMoreIn(row('"Unlock"'))).toEqual([1]);
  expect(strayMoreIn(zoomingRow("area.placeTitle"))).toEqual([]);
  expect(strayMoreIn(zoomingRow('"Unlock"'))).toEqual([1]);
  expect(strayMoreIn("else { door.openSettings(.more(.computer)) }")).toEqual([
    1,
  ]);
  expect(strayMoreIn("door?.open(.settingsPage(.more(.pendant)))")).toEqual([
    1,
  ]);
  expect(strayMoreIn("case .more(let area): Page(area)")).toEqual([]);
  expect(strayMoreIn("page(area.placeTitle, area, .more(area), [])")).toEqual(
    []
  );
});

test("nothing but a row named for it opens a named place", () => {
  const stray = [...new Glob("**/*.swift").scanSync(APP)].flatMap((file) =>
    strayMoreIn(swiftCodeOf(readFileSync(join(APP, file), "utf8"))).map(
      (line) => `${file}:${line}`
    )
  );
  expect(stray).toEqual([]);
});

/** Keys a named place says it draws, that nothing else in its file names: they would be on no tile and in no row. */
const undrawnIn = (text: string) =>
  [
    ...text.matchAll(
      /static let drawn\b[^=]*=([\s\S]*?)\n\s*(?=\n|\}|@|static|private|var|let)/g
    ),
    ...text.matchAll(/\bNamedPlaceFoot\([^()]*?\bdrawn: ([^\n]*)/g),
  ].flatMap(([whole, keys = ""]) => {
    const rest = text.replace(whole, "");
    // The list's own words, and a page handing its tiles' list to the foot.
    const names = (keys.match(/"[^"]*"|[A-Za-z_][\w.]*/g) ?? []).filter(
      (name) => name !== "Set" && !/(?:^|\.)drawn$/.test(name)
    );
    return names.filter((name) => {
      if (name.startsWith('"')) {
        return !rest.includes(name);
      }
      const uses = rest.match(
        new RegExp(
          `(?<!static let )(?<!\\w)${name.replaceAll(".", "\\.")}(?!\\w)`,
          "g"
        )
      );
      return !uses;
    });
  });

test("a key a named place says it draws, and doesn't, is caught", () => {
  const page = (tile: string) =>
    `static let drawn = [SettingsMap.a, calls]\n    static let calls = "x"\n\n Tile(key: SettingsMap.a)\n Tile(key: ${tile})`;
  expect(undrawnIn(page("Self.calls"))).toEqual([]);
  expect(undrawnIn(page("other"))).toEqual(["calls"]);
  expect(
    undrawnIn("NamedPlaceFoot(area: .phone, drawn: [SettingsMap.siri])")
  ).toEqual(["SettingsMap.siri"]);
});

test("every key a named place says it draws has its picture or row there", () => {
  const undrawn = [...new Glob("**/*.swift").scanSync(APP)].flatMap((file) =>
    undrawnIn(swiftCodeOf(readFileSync(join(APP, file), "utf8"))).map(
      (key) => `${file}: ${key}`
    )
  );
  expect(undrawn).toEqual([]);
});

test("no tap that opens a step on the computer drops why it didn't", () => {
  const silent = [...new Glob("**/*.swift").scanSync(APP)].filter((file) =>
    /_ = await \w+\.openMacSetupStep\(/.test(
      swiftCodeOf(readFileSync(join(APP, file), "utf8"))
    )
  );
  expect(silent).toEqual([]);
});
