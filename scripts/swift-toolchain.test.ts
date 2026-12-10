import { expect, test } from "bun:test";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

/** Every Swift file in the repo is formatted and linted by one config, the root's: `swift format` reads the nearest
 * `.swift-format` above a file, so a second one would quietly give a folder its own style. */
const strayFormatConfigsOf = (files: string[]) =>
  files.filter((f) => f.endsWith(".swift-format") && f !== ".swift-format");

test("one .swift-format, at the root", () => {
  const files = repoFiles(LIFE_CODE_DIR, ["."], [".swift-format"]);
  expect(files).toContain(".swift-format");
  expect(strayFormatConfigsOf(files)).toEqual([]);
  expect(
    strayFormatConfigsOf([".swift-format", "apps/mac/.swift-format"])
  ).toEqual(["apps/mac/.swift-format"]);
});
