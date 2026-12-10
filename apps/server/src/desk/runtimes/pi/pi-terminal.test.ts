import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIN } from "../../../core/clock";
import { hasLeftOf } from "../../../host/agents/open-session-records";
import type { PiTerminalLaunch } from "./pi-terminal";
import { terminalRecordOf } from "./pi-terminal";

// His window closed (SIGHUP) ends the launcher's program and leaves no record behind: a record outliving its process
// would read as open. Made-up launch: `sleep` stands in for pi.

/** The launcher started on `launch` (written to `file`), once its record is written. */
async function launched(file: string, launch: PiTerminalLaunch) {
  writeFileSync(file, JSON.stringify(launch));
  const launcher = Bun.spawn(
    [process.execPath, join(import.meta.dir, "pi-terminal.ts"), file],
    { stdio: ["ignore", "ignore", "inherit"] }
  );
  const record = join(launch.records, `${launcher.pid}.json`);
  for (let i = 0; i < 100 && !existsSync(record); i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: waits for the launcher's record
    await Bun.sleep(50);
  }
  return { launcher, record };
}

test("the launcher deletes its launch file, records the session while it runs, and leaves no record once his window closes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pi-terminal-"));
  const file = join(dir, "launch.json");
  const records = join(dir, "open");
  const launch: PiTerminalLaunch = {
    command: ["sleep", "60"],
    drop: [],
    entrypoint: "life-terminal",
    env: {},
    file: join(dir, "session.jsonl"),
    folder: dir,
    records,
    ref: "11111111-0000-4000-8000-000000000001",
    status: join(dir, "pi.status"),
  };
  const { launcher, record } = await launched(file, launch);
  expect(existsSync(record)).toBe(true);
  expect(existsSync(file)).toBe(false);
  launcher.kill("SIGHUP");
  await launcher.exited;
  expect(existsSync(record)).toBe(false);
});

test("pi-terminal-busy-taken-back: a pi run busy past 10 minutes with no session write is never taken back; its end is", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pi-status-"));
  const statusFile = join(dir, "1.status");
  const launch = {
    entrypoint: "life-terminal",
    file: join(dir, "none.jsonl"),
    ref: "11111111-0000-4000-8000-000000000002",
  };
  const startedAt = Date.parse("2026-12-01T10:00:00Z");
  const now = startedAt + 30 * MIN;
  const read = (r: ReturnType<typeof terminalRecordOf>) => ({
    entrypoint: r.entrypoint,
    pid: r.pid,
    sessionId: r.sessionId,
    since: null,
    status: r.status,
    statusAt: r.statusUpdatedAt,
  });
  // No status yet: idle since its start, so quiet 30 minutes is left.
  expect(
    hasLeftOf(read(terminalRecordOf(launch, 1, startedAt, statusFile)), now)
  ).toBe(true);
  // Its run started a minute in and still works: busy, never left.
  writeFileSync(
    statusFile,
    JSON.stringify({ at: startedAt + MIN, status: "busy" })
  );
  const busy = terminalRecordOf(launch, 1, startedAt, statusFile);
  expect(busy.status).toBe("busy");
  expect(hasLeftOf(read(busy), now)).toBe(false);
  // Its run ended 25 minutes in: quiet from then, left 10 minutes on.
  writeFileSync(
    statusFile,
    JSON.stringify({ at: startedAt + 25 * MIN, status: "idle" })
  );
  expect(
    hasLeftOf(read(terminalRecordOf(launch, 1, startedAt, statusFile)), now)
  ).toBe(false);
  expect(
    hasLeftOf(
      read(terminalRecordOf(launch, 1, startedAt, statusFile)),
      now + 10 * MIN
    )
  ).toBe(true);
});

test("terminal-stale-status-ignored: a busy status a crashed run left is deleted at launch and never read as this run's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pi-stale-"));
  const status = join(dir, "pi.status");
  const launch = {
    entrypoint: "life-terminal",
    file: join(dir, "none.jsonl"),
    ref: "11111111-0000-4000-8000-000000000003",
  };
  const startedAt = Date.parse("2026-12-01T10:00:00Z");
  writeFileSync(
    status,
    JSON.stringify({ at: startedAt - MIN, status: "busy" })
  );
  expect(terminalRecordOf(launch, 1, startedAt, status)).toMatchObject({
    status: "idle",
    statusUpdatedAt: startedAt,
  });
  // The launcher deletes it before pi runs (its `records` folder not made yet).
  const { launcher, record } = await launched(join(dir, "launch.json"), {
    ...launch,
    command: ["sleep", "60"],
    drop: [],
    env: {},
    folder: dir,
    records: join(dir, "open"),
    status,
  });
  expect(existsSync(status)).toBe(false);
  expect(JSON.parse(readFileSync(record, "utf8")).status).toBe("idle");
  launcher.kill("SIGHUP");
  await launcher.exited;
});
