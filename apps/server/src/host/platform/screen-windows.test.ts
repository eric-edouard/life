import { expect, test } from "bun:test";

import { isWindowsLockedOf } from "./screen-windows";

test("a Windows session is unlocked only when the helper says so", () => {
  const said = (stdout: string, code = 0) =>
    isWindowsLockedOf({ code, stdout });
  expect(said("false\r\n")).toBe(false);
  expect(said("true\r\n")).toBe(true);
  expect(said("null\r\n")).toBeNull();
  expect(said("")).toBeNull();
  expect(said("false\r\n", 1)).toBeNull();
});
