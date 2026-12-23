import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findSignInBrowser, verifyChrome } from "../../core/chrome";
import type { SignInBrowser } from "../../core/chrome";
import { WINDOWS } from "../../core/platform";
import { untilAnswers } from "../../core/proc";
import { WINDOWS_POWERSHELL } from "../../core/windows-powershell";
import {
  forgetLeftSignIns,
  signInWithChrome,
} from "../bridges/sign-in-browser";

// The real Chrome and Edge of GitHub's Windows, on a made-up site of this test's own. It opens windows, so only there.
const SIGN_IN = join(import.meta.dir, "../bridges/sign-in-browser.ts");
const profiles = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith("life-signin-"));

/** This PC's own browser of that name, found as Life finds it. */
const browserNamed = (name: SignInBrowser["name"]): SignInBrowser => {
  const found = findSignInBrowser({
    exists: (path) =>
      (name === "Chrome" || path.endsWith("msedge.exe")) && existsSync(path),
  });
  if (found?.name !== name) {
    throw new Error(`No ${name} on this runner`);
  }
  return found;
};

describe
  .skipIf(!(WINDOWS && process.env.CI === "true"))
  .each(["Chrome", "Edge"] as const)("signing in with the real %s", (name) => {
  let site: ReturnType<typeof Bun.serve>;
  let browser: SignInBrowser;
  let agent = "";
  beforeAll(() => {
    browser = browserNamed(name);
    site = Bun.serve({
      fetch(request) {
        agent = request.headers.get("user-agent") ?? "";
        return new URL(request.url).pathname === "/login"
          ? new Response("<script>location.href = '/home'</script>", {
              headers: {
                "content-type": "text/html",
                "set-cookie": "session=made-up; HttpOnly; Path=/",
              },
            })
          : new Response("signed in");
      },
      hostname: "127.0.0.1",
      port: 0,
    });
  });
  afterEach(() => {
    expect(profiles()).toEqual([]);
  });
  afterAll(async () => {
    await site.stop(true);
  });
  const step = (cookie: string) => ({
    fields: [
      {
        id: cookie,
        required: true,
        sources: [{ name: cookie, type: "cookie" }],
      },
    ],
    url: `${site.url.origin}/login`,
    user_agent: "Mozilla/5.0 (made up) Life test",
    wait_for_url_pattern: "/home$",
  });
  const opened = () =>
    untilAnswers(
      () => Promise.resolve(agent === "" ? undefined : agent),
      "the page",
      60_000,
      200
    );

  test("its publisher's signature is accepted, another's refused", async () => {
    await verifyChrome(browser.path, { name });
    const other = browserNamed(name === "Chrome" ? "Edge" : "Chrome");
    // The other browser, and a program of Windows' own.
    for (const path of [other.path, WINDOWS_POWERSHELL]) {
      await expect(verifyChrome(path, { name })).rejects.toThrow(
        `${name} failed publisher verification`
      );
    }
    const dir = mkdtempSync(join(tmpdir(), "life-other-signer-"));
    try {
      const path = join(dir, "browser.exe");
      copyFileSync(WINDOWS_POWERSHELL, path);
      await expect(
        signInWithChrome(step("session"), new AbortController().signal, {
          browser: { name, path },
        })
      ).rejects.toThrow("failed publisher verification");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 60_000);

  test("the site's cookie comes back, seen as the bridge's browser", async () => {
    const values = await signInWithChrome(
      step("session"),
      new AbortController().signal,
      { browser }
    );
    expect(values).toEqual(new Map([["session", "made-up"]]));
    expect(agent).toBe("Mozilla/5.0 (made up) Life test");
  }, 90_000);

  test("a cancel and the time limit each end it on the open page", async () => {
    const controller = new AbortController();
    agent = "";
    const cancelled = signInWithChrome(step("never"), controller.signal, {
      browser,
    });
    const cancel = opened().then(() => {
      controller.abort(new Error("cancelled"));
    });
    await expect(cancelled).rejects.toThrow("cancelled");
    await cancel;
    await expect(
      signInWithChrome(step("never"), new AbortController().signal, {
        browser,
        waitMs: 8000,
      })
    ).rejects.toThrow("not signed in within");
  }, 120_000);

  test("after Life itself is killed, the next look closes the window and deletes its profile", async () => {
    agent = "";
    const life = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { signInWithChrome } = await import(${JSON.stringify(SIGN_IN)});
await signInWithChrome(${JSON.stringify(step("never"))}, new AbortController().signal, { browser: ${JSON.stringify(browser)} });`,
      ],
      { env: process.env, stderr: "inherit", stdout: "inherit" }
    );
    await opened();
    life.kill("SIGKILL");
    await life.exited;
    expect(profiles()).toHaveLength(1);
    await forgetLeftSignIns();
  }, 90_000);
});
