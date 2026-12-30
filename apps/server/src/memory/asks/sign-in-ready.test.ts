import { expect, test } from "bun:test";

import { canSignInNow } from "./sign-in-ready";

test("a sign-in card is asked only where Life's own browser is, whatever else is installed", () => {
  for (const windows of [true, false]) {
    const own = windows
      ? "C:\\Life\\browser\\chrome.exe"
      : "/state/browser/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
    const at = windows
      ? { codeDir: "C:\\Life", stateDir: "C:\\State" }
      : { codeDir: "/code", stateDir: "/state" };
    expect(
      canSignInNow({ ...at, exists: (path) => path === own, windows })
    ).toBe(true);
    expect(
      canSignInNow({
        ...at,
        exists: (path) => path !== own && !path.includes("browser"),
        windows,
      })
    ).toBe(false);
  }
});
