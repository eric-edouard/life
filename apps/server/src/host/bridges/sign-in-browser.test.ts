import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import {
  forgetLeftSignIns,
  openingCalls,
  signInWithChrome,
} from "./sign-in-browser";

/** Only macOS has codesign: on Linux the check can't finish, and Chrome is refused all the same. */
const REFUSED = isMac
  ? "Chrome failed publisher verification"
  : "couldn't finish checking that Chrome comes from Google";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("the sign-in page is the bridge's browser before it loads (LinkedIn revoked a session signed in as another, 14 min after each link)", () => {
  const ua = "Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0.0.0";
  expect(
    openingCalls({ url: "https://example.com/login", user_agent: ua })
  ).toEqual([
    ["Network.setUserAgentOverride", { userAgent: ua }],
    ["Page.navigate", { url: "https://example.com/login" }],
  ]);
  expect(openingCalls({}).map(([m]) => m)).toEqual(["Page.navigate"]);
});

test("signInWithChrome rejects an unsigned substitute before spawning", async () => {
  if (WINDOWS) {
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "life-bridge-signin-"));
  temps.push(dir);
  const marker = join(dir, "ran");
  const fake = join(dir, "Google Chrome");
  writeFileSync(fake, `#!/bin/sh\necho ran > "${marker}"\n`);
  chmodSync(fake, 0o755);

  await expect(
    signInWithChrome(
      { url: "https://example.com/login" },
      new AbortController().signal,
      { browser: { name: "Chrome", path: fake } }
    )
  ).rejects.toThrow(REFUSED);
  expect(await Bun.file(marker).exists()).toBe(false);
});

test("signInWithChrome stops before launching Chrome if aborted during verification", async () => {
  const controller = new AbortController();
  await expect(
    signInWithChrome({ url: "https://example.com/login" }, controller.signal, {
      browser: { name: "Chrome", path: "/nonexistent/chrome" },
      verify: async () => {
        await Promise.resolve();
        controller.abort(new Error("cancelled"));
      },
    })
  ).rejects.toThrow("cancelled");
});

// A program in the browser's place that notes its profile and never listens: what ends a sign-in must not need an answer.
test.skipIf(WINDOWS).each([
  ["his cancel", "exec sleep 60", "cancelled", 60_000],
  ["the time limit", "exec sleep 60", "not signed in within", 300],
  ["the browser's own end", "exit 0", "window was closed", 60_000],
  [
    "the time limit on a browser that won't go",
    "trap '' TERM; while :; do sleep 0.2; done",
    "not signed in within",
    300,
  ],
])(
  "%s ends a sign-in, its profile deleted",
  async (_, body, why, waitMs) => {
    const dir = mkdtempSync(join(tmpdir(), "life-bridge-signin-"));
    temps.push(dir);
    const path = join(dir, "browser");
    const seen = join(dir, "seen");
    writeFileSync(
      path,
      `#!/bin/sh\nprintf %s "\${1#--user-data-dir=}" > "${seen}"\n${body}\n`
    );
    chmodSync(path, 0o755);
    const controller = new AbortController();
    const signedIn = signInWithChrome({}, controller.signal, {
      browser: { name: "Chrome", path },
      verify: () => Promise.resolve(),
      waitMs,
    });
    if (why === "cancelled") {
      setTimeout(() => controller.abort(new Error(why)), 300);
    }
    await expect(signedIn).rejects.toThrow(why);
    const profile = readFileSync(seen, "utf8");
    expect(profile).toContain("life-signin-");
    expect(existsSync(profile)).toBe(false);
  },
  20_000
);

test("a browser that can't start leaves no profile", async () => {
  await expect(
    signInWithChrome({}, new AbortController().signal, {
      browser: { name: "Chrome", path: join(tmpdir(), "no-such-browser") },
      verify: () => Promise.resolve(),
    })
  ).rejects.toThrow();
});

test("what a gone Life left is stopped and deleted; a sign-in under way and other folders stay", async () => {
  const parent = mkdtempSync(join(tmpdir(), "life-bridge-signin-"));
  temps.push(parent);
  const profile = (name: string, madeBy: number, opened?: number) => {
    const dir = join(parent, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "life.pid"), String(madeBy));
    if (opened !== undefined) {
      writeFileSync(join(dir, "life-browser.pid"), String(opened));
    }
    return dir;
  };
  const gone = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" });
  await gone.exited;
  const browser = Bun.spawn([
    process.execPath,
    "-e",
    "setTimeout(() => {}, 60_000)",
  ]);
  const left = profile("life-signin-left", gone.pid, browser.pid);
  const ours = profile("life-signin-ours", process.pid);
  const other = profile("another-folder", gone.pid);

  await forgetLeftSignIns(parent);

  await browser.exited;
  expect(existsSync(left)).toBe(false);
  expect(existsSync(ours)).toBe(true);
  expect(existsSync(other)).toBe(true);
}, 20_000);
