import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  chromeEnvOf,
  findChrome,
  findSignInBrowser,
  verifyChrome,
} from "./chrome";
import { isMac, WINDOWS } from "./platform";

/** Only macOS has codesign: on Linux the check can't finish, and Chrome is refused all the same. */
const REFUSED = isMac
  ? "Chrome failed publisher verification"
  : "couldn't finish checking that Chrome comes from Google";

const temps: string[] = [];
const makeTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-chrome-test-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("findChrome", () => {
  test("macOS prefers /Applications then ~/Applications and ignores ~/.playwriter/browsers", () => {
    const sys = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const user =
      "/Users/alex/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const playwriter =
      "/Users/alex/.playwriter/browsers/chrome-130/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";

    expect(
      findChrome({
        exists: (p) => p === sys || p === user,
        home: "/Users/alex",
        windows: false,
      })
    ).toBe(sys);

    expect(
      findChrome({
        exists: (p) => p === user || p === playwriter,
        home: "/Users/alex",
        windows: false,
      })
    ).toBe(user);

    expect(
      findChrome({
        exists: (p) => p === playwriter,
        home: "/Users/alex",
        windows: false,
      })
    ).toBeUndefined();
  });

  test("Windows checks ProgramFiles, ProgramFiles(x86), then LOCALAPPDATA and ignores Playwriter caches", () => {
    const env = {
      LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
    };
    const pf = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const pf86 =
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
    const local =
      "C:\\Users\\alex\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    const playwriter =
      "C:\\Users\\alex\\.playwriter\\browsers\\chrome-130\\chrome.exe";

    expect(
      findChrome({ env, exists: (p) => p === pf || p === local, windows: true })
    ).toBe(pf);
    expect(
      findChrome({
        env,
        exists: (p) => p === pf86 || p === local,
        windows: true,
      })
    ).toBe(pf86);
    expect(findChrome({ env, exists: (p) => p === local, windows: true })).toBe(
      local
    );
    expect(
      findChrome({ env, exists: (p) => p === playwriter, windows: true })
    ).toBeUndefined();
  });
});

test("signing in uses Chrome, Edge on a PC without it, and nothing else", () => {
  const env = {
    LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local",
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
  };
  const chrome =
    "C:\\Users\\alex\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
  const edge =
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const found = (there: string[], windows = true) =>
    findSignInBrowser({
      env,
      exists: (p) => there.includes(p),
      home: "/Users/alex",
      windows,
    });
  expect(found([edge, chrome])).toEqual({ name: "Chrome", path: chrome });
  expect(found([edge])).toEqual({ name: "Edge", path: edge });
  expect(found([])).toBeUndefined();
  expect(found([edge], false)).toBeUndefined();
});

describe("chromeEnvOf", () => {
  test("passes only minimal OS vars and drops Life secrets on both platforms", () => {
    expect(
      chromeEnvOf({ home: "/Users/alex", tmp: "/tmp/x", windows: false })
    ).toEqual({ HOME: "/Users/alex", TMPDIR: "/tmp/x" });

    const winEnv = chromeEnvOf({
      env: {
        LIFE_LOCAL_KEY: "secret-key",
        LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local",
        OP_SERVICE_ACCOUNT_TOKEN: "secret-op",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        SystemRoot: "C:\\Windows",
        TEMP: "C:\\Temp",
        TMP: "C:\\Temp",
        USERPROFILE: "C:\\Users\\alex",
        WINDIR: "C:\\Windows",
      },
      windows: true,
    });
    expect(winEnv).toEqual({
      LOCALAPPDATA: "C:\\Users\\alex\\AppData\\Local",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      USERPROFILE: "C:\\Users\\alex",
      WINDIR: "C:\\Windows",
    });
    expect(winEnv.LIFE_LOCAL_KEY).toBeUndefined();
    expect(winEnv.OP_SERVICE_ACCOUNT_TOKEN).toBeUndefined();
  });
});

describe("verifyChrome", () => {
  test("rejects an unsigned substitute and a non-Google binary on macOS", async () => {
    if (WINDOWS) {
      return;
    }
    const dir = makeTemp();
    const fake = join(dir, "Google Chrome");
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);

    await expect(verifyChrome(fake, { windows: false })).rejects.toThrow(
      REFUSED
    );
    await expect(verifyChrome("/bin/sh", { windows: false })).rejects.toThrow(
      REFUSED
    );
  });

  test("Windows verifier uses absolute PowerShell path, passes Chrome path via env, and rejects non-zero status", async () => {
    const calls: {
      args: readonly string[];
      env?: Record<string, string>;
      file: string;
    }[] = [];
    await verifyChrome(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      {
        run: (file, args, env) => {
          calls.push({ args, env, file });
          return 0;
        },
        windows: true,
      }
    );
    expect(calls).toHaveLength(1);
    // Windows spells its own folder "system32".
    expect(calls[0]?.file.toLowerCase()).toBe(
      "c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe"
    );
    expect(calls[0]?.env?.LIFE_CHROME_PATH).toBe(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    );
    expect(calls[0]?.args.join(" ")).not.toContain("Program Files");
    // A bare cmdlet name makes PowerShell scan every installed module first, past the check's time limit.
    expect(calls[0]?.args.at(-1)).toContain(
      "Microsoft.PowerShell.Security\\Get-AuthenticodeSignature"
    );

    await expect(
      verifyChrome("C:\\fake\\chrome.exe", {
        run: () => 1,
        windows: true,
      })
    ).rejects.toThrow("Chrome failed publisher verification");
  });

  test("Edge is held to Microsoft's signature, and its refusals name it", async () => {
    const scripts: string[] = [];
    const check = (status: number | null) =>
      verifyChrome("C:\\made\\up\\msedge.exe", {
        name: "Edge",
        run: (_file, args) => {
          scripts.push(args.at(-1) ?? "");
          return status;
        },
        windows: true,
      });
    await check(0);
    expect(scripts[0]).toContain("CN=Microsoft Corporation");
    expect(scripts[0]).not.toContain("Google");
    await expect(check(1)).rejects.toThrow(
      "Edge failed publisher verification"
    );
    await expect(check(null)).rejects.toThrow(
      "couldn't finish checking that Edge comes from Microsoft"
    );
  });

  test.each([true, false])(
    "a check that did not finish refuses, and says so (Windows: %p)",
    async (windows) => {
      await expect(
        verifyChrome("/made/up/chrome", { run: () => null, windows })
      ).rejects.toThrow("couldn't finish checking");
    }
  );
});
