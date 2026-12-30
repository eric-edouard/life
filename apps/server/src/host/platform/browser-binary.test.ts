import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  findLifeBrowser,
  lifeBrowserCandidatesOf,
  stagehandExtensionDir,
  verifyLifeBrowser,
} from "./browser-binary";

describe("findLifeBrowser", () => {
  test("macOS prefers Life-managed browser, then /Applications, then ~/Applications, and ignores unsigned caches", () => {
    const managed =
      "/state/browser/Brave Browser.app/Contents/MacOS/Brave Browser";
    const sys = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
    const user =
      "/Users/alex/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
    const unsigned =
      "/Users/alex/.cache/browsers/chrome-130/Chromium.app/Contents/MacOS/Chromium";

    expect(
      findLifeBrowser({
        exists: (p) => p === managed || p === sys,
        home: "/Users/alex",
        stateDir: "/state",
        windows: false,
      })
    ).toBe(managed);

    expect(
      findLifeBrowser({
        exists: (p) => p === user || p === unsigned,
        home: "/Users/alex",
        stateDir: "/state",
        windows: false,
      })
    ).toBe(user);

    expect(
      findLifeBrowser({
        exists: (p) => p === unsigned,
        home: "/Users/alex",
        stateDir: "/state",
        windows: false,
      })
    ).toBeUndefined();
  });

  test("Windows prefers Life-managed browser, then ProgramFiles, ProgramFiles(x86), LOCALAPPDATA", () => {
    const env = {
      LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
    };
    const candidates = lifeBrowserCandidatesOf({
      env,
      stateDir: "C:\\LifeState",
      windows: true,
    });
    expect(candidates[0]).toBe("C:\\LifeState\\browser\\brave.exe");
    expect(candidates).toContain(
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
    );
    expect(candidates).toContain(
      "C:\\Users\\alex\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
    );
  });
});

describe("verifyLifeBrowser", () => {
  test("macOS invokes codesign with Brave Software Team ID and fails closed on non-zero or timeout", async () => {
    const calls: { args: readonly string[]; file: string }[] = [];
    await verifyLifeBrowser("/Applications/Brave Browser.app", {
      run: (file, args) => {
        calls.push({ args, file });
        return 0;
      },
      windows: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe("/usr/bin/codesign");
    expect(calls[0]?.args.join(" ")).toContain("KL8N8XSYF4");
    expect(calls[0]?.args.join(" ")).toContain("com.brave.Browser");

    await expect(
      verifyLifeBrowser("/Applications/Brave Browser.app", {
        run: () => 1,
        windows: false,
      })
    ).rejects.toThrow("isn’t signed");

    await expect(
      verifyLifeBrowser("/Applications/Brave Browser.app", {
        run: () => null,
        windows: false,
      })
    ).rejects.toThrow("couldn’t finish verifying");
  });

  test("Windows verifies Authenticode signer and passes executable via env", async () => {
    let seenPath: string | undefined;
    await verifyLifeBrowser("C:\\LifeState\\browser\\brave.exe", {
      run: (_file, _args, env) => {
        seenPath = env?.LIFE_BROWSER_PATH;
        return 0;
      },
      windows: true,
    });
    expect(seenPath).toBe("C:\\LifeState\\browser\\brave.exe");

    await expect(
      verifyLifeBrowser("C:\\LifeState\\browser\\brave.exe", {
        run: () => 1,
        windows: true,
      })
    ).rejects.toThrow("isn’t signed");
  });
});

test("stagehandExtensionDir resolves packaged LIFE_CODE_DIR/assets/stagehand-extension first", () => {
  const packaged = join("/app/Resources/life", "assets", "stagehand-extension");
  expect(
    stagehandExtensionDir(
      (p) => p === join(packaged, "manifest.json"),
      "/app/Resources/life"
    )
  ).toBe(packaged);
});
