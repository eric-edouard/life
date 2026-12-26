import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkBrowserConnection,
  parseBrowserListOutput,
} from "./project-tools";

test("parseBrowserListOutput requires a real extension or direct row and ignores headless-only tables and tips", () => {
  expect(
    parseBrowserListOutput(`
Waiting for extension to connect...
Extension did not connect within timeout
KEY       TYPE      BROWSER            PROFILE
headless  headless  Chrome (Headless)  -

Use with: playwriter session new [--browser <key>]
`)
  ).toBe("disconnected");

  expect(
    parseBrowserListOutput(`
No browsers detected.

  Extension: click the Playwriter icon on a tab to connect
  Direct:    open chrome://inspect/#remote-debugging in Chrome
`)
  ).toBe("disconnected");

  expect(
    parseBrowserListOutput(`
KEY       TYPE       BROWSER            PROFILE
abc123    extension  Chrome             Default
headless  headless   Chrome (Headless)  -

Use with: playwriter session new [--browser <key>]
`)
  ).toBe("connected");

  expect(
    parseBrowserListOutput(`
KEY    TYPE      BROWSER  PROFILE
local  --direct  Chrome   9222

Connect with: playwriter session new --direct
`)
  ).toBe("connected");
});

test.skipIf(process.platform === "win32")(
  "checkBrowserConnection passes user env, parses attached vs headless-only output, and classifies waiting-for-extension timeout",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-browser-check-"));
    const bin = join(dir, "bin");
    const helper = join(dir, "bun");
    const playwriter = join(bin, "playwriter");
    const writeStub = async (body: string) =>
      await writeFile(playwriter, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    try {
      await mkdir(bin, { recursive: true });

      expect(await checkBrowserConnection(dir, helper, 1000, () => false)).toBe(
        "not_applicable"
      );

      // Headless-only table + tips -> disconnected (also verifies HOME is passed).
      await writeStub(`
test -n "$HOME" || exit 2
cat <<'EOF'
KEY       TYPE      BROWSER            PROFILE
headless  headless  Chrome (Headless)  -

Use with: playwriter session new [--browser <key>]
EOF
`);
      expect(await checkBrowserConnection(dir, helper, 1000, () => true)).toBe(
        "disconnected"
      );

      // Real extension row -> connected.
      await writeStub(`
cat <<'EOF'
KEY       TYPE       BROWSER            PROFILE
ext-1     extension  Chrome             Profile 1
headless  headless   Chrome (Headless)  -
EOF
`);
      expect(await checkBrowserConnection(dir, helper, 1000, () => true)).toBe(
        "connected"
      );

      // Waiting for extension until timeout -> disconnected (not unknown).
      await writeStub(`
echo "Waiting for extension to connect..."
exec sleep 5
`);
      expect(await checkBrowserConnection(dir, helper, 200, () => true)).toBe(
        "disconnected"
      );

      // Silent hang timeout -> unknown.
      await writeStub("exec sleep 5");
      expect(await checkBrowserConnection(dir, helper, 200, () => true)).toBe(
        "unknown"
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
);
