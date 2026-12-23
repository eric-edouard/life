import { expect, test } from "bun:test";

import { openSetupOf } from "./host-platform-mac";

test("a setup page opens in the Life.app this helper runs from, not in another copy macOS knows", () => {
  expect(
    openSetupOf("power", "/Applications/Life.app/Contents/Helpers/eventkit")
  ).toEqual(["open", "-a", "/Applications/Life.app", "life-setup://power"]);
});

test("outside the app the link alone opens it", () => {
  expect(openSetupOf("power", undefined)).toEqual([
    "open",
    "life-setup://power",
  ]);
  expect(openSetupOf("power", "/tmp/build/eventkit")).toEqual([
    "open",
    "life-setup://power",
  ]);
});
