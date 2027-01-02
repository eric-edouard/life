import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { buildNumber, byInstant, MIN, minutes } from "./clock";
import { repoFiles } from "./git";
import { LIFE_CODE_DIR } from "./paths";

const RAW_NOW = /new Date\(\)|Date\.now\(\)/;
/** Code that may read now itself: the clock, the install page's server, which runs alone under launchd and imports
 * nothing of Life (`scripts/release/ota-server.ts`), its page (`scripts/release/ota-page.ts`, split out of the server by #3275), whose script runs in
 * the phone's browser, and the gate's step runner,
 * which ages its workers' files by the real clock (`scripts/gates/run-step.ts`). */
const OWN_CLOCK = new Set([
  "apps/server/src/core/clock.ts",
  "scripts/release/ota-page.ts",
  "scripts/release/ota-server.ts",
  "scripts/release/ota-server-push.ts",
  "scripts/gates/run-step.ts",
]);

test("no code reads now but through clock()", async () => {
  const code = repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src", "scripts"],
    [".ts"]
  ).filter((f) => !(f.endsWith(".test.ts") || OWN_CLOCK.has(f)));
  const texts = await Promise.all(
    code.map((f) => Bun.file(join(LIFE_CODE_DIR, f)).text())
  );
  expect(code.filter((_, i) => RAW_NOW.test(texts[i] ?? ""))).toEqual([]);
}, 20_000); // every source file read: seconds on Windows, where a first open is slow

test("minutes rounds durations and omits an empty hour remainder", () => {
  expect([0, 0.5, 12, 59.5, 60, 98].map((m) => minutes(m * MIN))).toEqual([
    "0 min",
    "1 min",
    "12 min",
    "1 h",
    "1 h",
    "1 h 38 min",
  ]);
});

test("LIFE_NOW freezes a second Life's clock and is refused on his own data", () => {
  const run = (env: Record<string, string>) =>
    Bun.spawnSync(
      [
        "bun",
        "-e",
        'require("./platform"); console.log(require("./clock").clock().toISOString())',
      ],
      // Out of test mode, where the data folder is always a test copy.
      { cwd: import.meta.dir, env: { ...process.env, NODE_ENV: "", ...env } }
    );
  const at = "2026-03-01T09:30:00.000Z";
  const copy = run({ LIFE_NOW: at, LIFE_OWNER_DATA_DIR: "/tmp/a-copy" });
  expect(copy.stdout.toString().trim()).toBe(at);
  const own = run({
    LIFE_NOW: at,
    LIFE_OWNER_DATA_DIR: join(homedir(), "Life"),
  });
  expect(own.exitCode).not.toBe(0);
  expect(own.stderr.toString()).toContain("never his own data");
});

test("LIFE_REPLAY_CLOCK moves a replayed copy's clock, alone, never on his own data", () => {
  const file = join(mkdtempSync(join(tmpdir(), "replay-clock-")), "clock");
  const run = (env: Record<string, string>) =>
    Bun.spawnSync(
      [
        "bun",
        "-e",
        `require("./platform"); const c = require("./clock"); const fs = require("node:fs");
        const a = c.clock().toISOString(); fs.writeFileSync(${JSON.stringify(file)}, "2026-11-20T08:00:00Z");
        console.log(a, c.clock().toISOString(), c.isMeasuredCopy())`,
      ],
      { cwd: import.meta.dir, env: { ...process.env, NODE_ENV: "", ...env } }
    );
  writeFileSync(file, "2026-11-19T06:00:00.000Z");
  const copy = run({
    LIFE_OWNER_DATA_DIR: "/tmp/a-copy",
    LIFE_REPLAY_CLOCK: file,
  });
  expect(copy.stdout.toString().trim()).toBe(
    "2026-11-19T06:00:00.000Z 2026-11-20T08:00:00.000Z true"
  );
  writeFileSync(file, "2026-11-19T06:00:00.000Z");
  const own = run({
    LIFE_OWNER_DATA_DIR: join(homedir(), "Life"),
    LIFE_REPLAY_CLOCK: file,
  });
  expect(own.stderr.toString()).toContain("never his own data");
  const both = run({
    LIFE_NOW: "2026-11-19T06:00:00.000Z",
    LIFE_OWNER_DATA_DIR: "/tmp/a-copy",
    LIFE_REPLAY_CLOCK: file,
  });
  expect(both.stderr.toString()).toContain("one clock at a time");
});

const BUILD_NUMBER = /^\d{8}\.\d{4}$/;

test("buildNumber is the UTC build time", () => {
  expect(buildNumber()).toMatch(BUILD_NUMBER);
});

test("byInstant orders instants with different offsets by the moment they name", () => {
  const earlier = "2026-12-09T10:00:00+07:00"; // 03:00Z
  const later = "2026-12-09T09:00:00Z";
  expect([later, earlier].sort(byInstant)).toEqual([earlier, later]);
});
