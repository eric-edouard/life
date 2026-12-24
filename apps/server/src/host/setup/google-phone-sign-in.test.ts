import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { startGoogleSignIn } from "./google-phone-sign-in";
import { createPhoneSignIn } from "./phone-sign-in";

// gog stands in as a shell script, so these don't run on Windows.
const STATE = "made-up-state";
const CALLBACK = "http://127.0.0.1:50244/oauth2/callback";
const PAGE = `https://accounts.example.test/auth?redirect_uri=${encodeURIComponent(CALLBACK)}&state=${STATE}`;

/** A sign-in against a made-up gog that prints its page, reads where it ended and then runs `rest`. */
async function withFakeGog(
  rest: string,
  run: (
    start: (address: string) => ReturnType<typeof startGoogleSignIn>,
    dir: string
  ) => Promise<void>
) {
  const dir = mkdtempSync(join(tmpdir(), "life-fake-gog-"));
  const path = process.env.PATH;
  writeFileSync(
    join(dir, "gog"),
    `#!/bin/sh
echo "$@" > '${dir}/argv'
echo "Visit this URL to authorize:" >&2
echo '${PAGE}' >&2
read -r pasted
echo "$pasted" > '${dir}/stdin'
${rest}
`
  );
  chmodSync(join(dir, "gog"), 0o700);
  process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
  try {
    await run(
      (address) =>
        startGoogleSignIn(address, {
          run: () =>
            Promise.resolve({
              code: 0,
              stderr: "",
              stdout: JSON.stringify({ clients: [{ client: "life" }] }),
            }),
        }),
      dir
    );
  } finally {
    process.env.PATH = path;
    rmSync(dir, { force: true, recursive: true });
  }
}

test.skipIf(process.platform === "win32")(
  "computer-sign-in-other-account: a sign-in with another address says so, without quoting gog",
  () =>
    withFakeGog(
      `echo "exchange code: authorized as bea@example.test, expected ana@example.test" >&2
exit 1`,
      async (start) => {
        const google = await start("ana@example.test");
        await expect(google.finish(`${CALLBACK}?code=1`)).rejects.toThrow(
          /^You signed in with another Google account\. Choose the address you typed\.$/u
        );
      }
    )
);

test.skipIf(process.platform === "win32")(
  "computer-sign-in-google: gog takes the page's end on stdin, never as an argument",
  () =>
    withFakeGog("echo '{}'", async (start, dir) => {
      const signIn = createPhoneSignIn({ google: start });
      const started = await signIn.start({
        address: "ana@example.test",
        what: "google",
      });
      if (!("flow" in started)) {
        throw new Error("the sign-in stayed on the computer");
      }
      const callback = `${CALLBACK}?code=one-time&state=${STATE}`;
      await signIn.finish(started.flow, callback);
      expect(readFileSync(join(dir, "stdin"), "utf8").trim()).toBe(callback);
      const argv = readFileSync(join(dir, "argv"), "utf8");
      expect(argv).toContain("--manual");
      expect(argv).toContain("--gmail-scope=read-send");
      expect(argv).not.toContain("one-time");
    })
);
