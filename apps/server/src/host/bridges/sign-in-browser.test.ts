import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import { openingCalls, signInWithChrome } from "./sign-in-browser";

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
      { chromePath: fake }
    )
  ).rejects.toThrow(REFUSED);
  expect(await Bun.file(marker).exists()).toBe(false);
});

test("signInWithChrome stops before launching Chrome if aborted during verification", async () => {
  const controller = new AbortController();
  await expect(
    signInWithChrome({ url: "https://example.com/login" }, controller.signal, {
      chromePath: "/nonexistent/chrome",
      verify: async () => {
        await Promise.resolve();
        controller.abort(new Error("cancelled"));
      },
    })
  ).rejects.toThrow("cancelled");
});
