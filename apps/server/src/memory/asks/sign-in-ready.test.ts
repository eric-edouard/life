import { describe, expect, test } from "bun:test";

import { canSignInNow } from "./sign-in-ready";

describe("canSignInNow", () => {
  test("returns true on Windows when desktop Google Chrome is installed", () => {
    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    expect(
      canSignInNow({
        env: { ProgramFiles: "C:\\Program Files" },
        exists: (path) => path === chrome,
        windows: true,
      })
    ).toBe(true);
  });

  test("returns false on Windows when desktop Google Chrome is missing", () => {
    expect(
      canSignInNow({
        env: {
          LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local",
          ProgramFiles: "C:\\Program Files",
        },
        exists: () => false,
        windows: true,
      })
    ).toBe(false);
  });

  test("returns true on macOS when desktop Google Chrome is installed and false when missing", () => {
    const macChrome =
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(
      canSignInNow({
        exists: (path) => path === macChrome,
        windows: false,
      })
    ).toBe(true);
    expect(
      canSignInNow({
        exists: () => false,
        windows: false,
      })
    ).toBe(false);
  });
});
