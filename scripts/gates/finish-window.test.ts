import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";


// "Finish at your computer" tells him to look for the Life window it draws: its words must be the ones the Mac app
// shows, so a change there changes the drawing too.

const WINDOW =
  "apps/ios/Kit/Sources/LifeNavigation/Navigation/FinishWindow.swift";
const literal = /"(?:[^"\\\n]|\\.)+"/g;

test("the window the phone draws has the Mac app's own words", () => {
  const drawn =
    swiftCodeOf(readFileSync(join(LIFE_CODE_DIR, WINDOW), "utf8")).match(
      literal
    ) ?? [];
  expect(drawn.length).toBeGreaterThan(8);
  const shown = repoFiles(LIFE_CODE_DIR, ["apps/mac/Sources"], [".swift"])
    .map((file) => readFileSync(join(LIFE_CODE_DIR, file), "utf8"))
    .join("\n");
  expect(drawn.filter((words) => !shown.includes(words))).toEqual([]);
});
