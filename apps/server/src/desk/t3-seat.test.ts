import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickedSeatOf, readT3Block, readT3Thread, type T3 } from "./t3-seat";

/** A fake `t3`: `thread show` answers `shown` for thread `t-1`, and T3's "no longer available" for any other. */
function fakeT3(shown: unknown, store?: (db: Database) => void): T3 {
  const dir = mkdtempSync(join(tmpdir(), "t3-seat-"));
  const bin = join(dir, "t3");
  writeFileSync(join(dir, "shown.json"), JSON.stringify(shown));
  writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$3" = "t-1" ]; then cat "${dir}/shown.json"; exit 0; fi\necho "Thread $3 is no longer available." >&2\nexit 1\n`
  );
  chmodSync(bin, 0o755);
  const path = join(dir, "statev2.sqlite");
  const db = new Database(path);
  db.run(
    "create table orchestration_v2_projection_messages (message_id text primary key, thread_id text not null, role text not null, created_at text not null, payload_json text not null)"
  );
  store?.(db);
  db.close();
  return { bin, store: path };
}

const DOWN = /does not answer/;
const CHANGED = /changed shape/;

const message = (id: string, createdBy: string, at: string) =>
  [id, "t-1", "user", at, JSON.stringify({ createdBy })] as const;

const SHOWN = {
  messages: [{ role: "assistant", text: "Opened a PR." }],
  thread: {
    archived: false,
    latestRunId: "run-1",
    link: "https://example.test/t-1",
    pendingRequestCount: 0,
    pullRequests: [
      { number: 7, state: "open", url: "https://example.test/pr/7" },
    ],
    status: "completed",
  },
};

describe("the T3 seat", () => {
  test("his own typing is told from Life's sends by T3's record of who wrote it, never the text", async () => {
    const t3 = fakeT3(SHOWN, (db) => {
      const insert = db.prepare(
        "insert into orchestration_v2_projection_messages values (?, ?, ?, ?, ?)"
      );
      insert.run(...message("m1", "agent", "2026-12-04T10:00:00Z"));
      insert.run(...message("m2", "user", "2026-12-04T10:05:00Z"));
      // Life's later send says it is his: still Life's.
      insert.run(...message("m3", "agent", "2026-12-04T10:09:00Z"));
    });
    expect(await readT3Thread(t3, "t-1")).toEqual({
      link: "https://example.test/t-1",
      ownerTypedAt: "2026-12-04T10:05:00Z",
      pullRequests: [
        { number: 7, state: "open", url: "https://example.test/pr/7" },
      ],
      question: false,
      reply: "Opened a PR.",
      run: "run-1",
      status: "completed",
    });
  });

  test("a thread T3 no longer knows, or archived, is gone", async () => {
    expect(await readT3Thread(fakeT3(SHOWN), "t-2")).toBeUndefined();
    const archived = { ...SHOWN, thread: { ...SHOWN.thread, archived: true } };
    expect(await readT3Thread(fakeT3(archived), "t-1")).toBeUndefined();
  });

  test("the seat runs only while T3 answers and its store reads as expected", async () => {
    expect(await readT3Block(fakeT3(SHOWN))).toBeUndefined();
    expect(
      await readT3Block({ ...fakeT3(SHOWN), bin: "/nonexistent/t3" })
    ).toMatch(DOWN);
    const changed = fakeT3(SHOWN, (db) =>
      db.run("drop table orchestration_v2_projection_messages")
    );
    expect(await readT3Block(changed)).toMatch(CHANGED);
  });
});

test("a new thread runs on his picker's choice, and on the seat's own when the picker fails or is unset", async () => {
  const seat = { model: "seat-model", provider: "seatProvider" };
  const dir = mkdtempSync(join(tmpdir(), "t3-pick-"));
  const picker = (body: string) => {
    const path = join(dir, `pick-${Bun.hash(body).toString(36)}`);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const ok = picker(
    `echo '{"t3ModelSelection":{"instanceId":"p","model":"m","options":[{"id":"fastMode","value":false}]}}'`
  );
  expect(await pickedSeatOf({ ...seat, pick: ok })).toEqual({
    model: "m",
    options: { fastMode: "false" },
    provider: "p",
  });
  const failing = { ...seat, pick: picker("exit 1") };
  expect(await pickedSeatOf(failing)).toBe(failing);
  expect(await pickedSeatOf(seat)).toBe(seat);
});
