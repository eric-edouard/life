import { expect, test } from "bun:test";

import { isWindowsLockedOf, letGoOfScreenOnWindows } from "./screen-windows";

test("a Windows session is unlocked only when the helper says so", () => {
  const said = (stdout: string, code = 0) =>
    isWindowsLockedOf({ code, stdout });
  expect(said("false\r\n")).toBe(false);
  expect(said("true\r\n")).toBe(true);
  expect(said("null\r\n")).toBeNull();
  expect(said("")).toBeNull();
  expect(said("false\r\n", 1)).toBeNull();
});

test("letting go never stops a start, a stop or an update: no helper, one that is gone, one that fails", () => {
  const letGoWith = (helper?: string) => () => letGoOfScreenOnWindows(helper);
  expect(letGoWith()).not.toThrow();
  expect(letGoWith("/no/such/life-screen.exe")).not.toThrow();
  // This runtime knows no `release`: it leaves with an error.
  expect(letGoWith(process.execPath)).not.toThrow();
});
