import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../core/platform";
import { setSettings, settings } from "../core/settings";
import { agentInRole } from "../host/desk-read";
import { register } from "./agent-actions";
import { readLifeFix, startLifeFix } from "./life-fix";
import type { T3 } from "./t3-seat";
import { askedOf, callDoorOf, setup } from "./test-desk";

// A Life fix on a made-up `t3` and T3 store: one new thread in his checkout, on his picker's model, briefed; nothing when off.

function fakeT3() {
  const dir = mkdtempSync(join(tmpdir(), "life-fix-"));
  const bin = join(dir, "t3");
  writeFileSync(
    bin,
    `#!/bin/sh
D="${dir}"
case "$2" in
  start) echo "$@" >> "$D/started"; cat > "$D/brief"; echo '{"threadId":"t-1"}' ;;
  show) if [ "$3" = "t-1" ]; then echo '{"messages":[],"thread":{"archived":false,"latestRunId":null,"link":"https://example.test/t-1","pendingRequestCount":0,"pullRequests":[],"status":"running"}}'; exit 0; fi
        echo "Thread $3 is no longer available." >&2; exit 1 ;;
esac
`
  );
  chmodSync(bin, 0o755);
  const store = join(dir, "statev2.sqlite");
  const db = new Database(store);
  db.run(
    "create table orchestration_v2_projection_messages (message_id text primary key, thread_id text not null, role text not null, created_at text not null, payload_json text not null)"
  );
  db.close();
  const pick = join(dir, "pick");
  writeFileSync(
    pick,
    `#!/bin/sh\necho '{"t3ModelSelection":{"instanceId":"pickedProvider","model":"picked-model","options":[{"id":"effort","value":"medium"}]}}'\n`
  );
  chmodSync(pick, 0o755);
  const t3: T3 = { bin, store };
  return { dir, pick, t3 };
}

const startsIn = (dir: string) =>
  existsSync(join(dir, "started"))
    ? readFileSync(join(dir, "started"), "utf8").trim().split("\n").length
    : 0;

test("a bug he reports starts one T3 thread in his Life checkout, on his picker's model, with the brief after Life's rules", async () => {
  const { dir, pick, t3 } = fakeT3();
  const fix = {
    model: "seat-model",
    pick,
    provider: "seatProvider",
    repo: "/made/up/life",
  };
  const { desk } = setup();
  expect(
    await startLifeFix(desk, 1, "The reply repeats itself", fix, t3)
  ).toEqual({ thread: "t-1" });
  const started = readFileSync(join(dir, "started"), "utf8");
  expect(started).toContain("start /made/up/life -");
  expect(started).toContain("--branch life-fix/");
  expect(started).toContain(
    "--provider pickedProvider --model picked-model --option effort=medium"
  );
  const brief = readFileSync(join(dir, "brief"), "utf8");
  expect(brief).toContain("stay out of the code, tests, commits");
  expect(brief.endsWith("The reply repeats itself")).toBe(true);
  // One per ask: its repeat gets the first, never a second thread.
  expect(await startLifeFix(desk, 1, "again", fix, t3)).toEqual({
    thread: "t-1",
  });
  expect(startsIn(dir)).toBe(1);
});

test("off, on a second Life, or with T3 not answering: no thread, and the main session complains instead; a failed start may be retried", async () => {
  const { dir, t3 } = fakeT3();
  const { desk } = setup();
  expect(readLifeFix(false)).toBeUndefined();
  await expect(startLifeFix(desk, 1, "brief", undefined, t3)).rejects.toThrow(
    "use `complain`"
  );
  const fix = { model: "m", provider: "p", repo: "/made/up/life" };
  await expect(
    startLifeFix(desk, 2, "brief", fix, { ...t3, bin: "/nonexistent/t3" })
  ).rejects.toThrow("T3 did not start it");
  expect(await startLifeFix(desk, 2, "brief", fix, t3)).toEqual({
    thread: "t-1",
  });
  expect(startsIn(dir)).toBe(1);
});

test("through the door: the main session alone, on his own words, starts it once per ask", async () => {
  const { dir } = fakeT3();
  const was = { desk: settings().desk, path: process.env.PATH };
  process.env.PATH = `${dir}:${process.env.PATH}`;
  // His own Life: a second Life never offers it (`readLifeFix`).
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  setSettings({
    desk: {
      lifeFix: { model: "m", provider: "p", repo: "/made/up/life" },
      runtimes: {},
    },
  });
  try {
    const t = setup();
    t.desk.runtimes = { pi: t.fake.runtime };
    const words = "The answer repeats its first line, fix it.";
    const worker = register(t.desk, { brief: "Test brief", runtime: "pi" });
    await askedOf(t, words, async (ref) => {
      const main = agentInRole(t.desk.db, "main")?.id ?? "";
      const call = (id: string, said: string) =>
        callDoorOf(t, id, "start_life_fix", { brief: words, said });
      expect(await call(main, "Not the owner's words.")).toContain(
        "must be his own words"
      );
      expect(await call(worker, words)).toContain("the main session's alone");
      expect(startsIn(dir)).toBe(0);
      expect(await call(main, words)).toContain("t-1");
      expect(await call(main, words)).toContain("t-1");
      expect(startsIn(dir)).toBe(1);
      t.fake.hear(ref, { kind: "words", text: "Started." });
    });
  } finally {
    own.mockRestore();
    process.env.PATH = was.path;
    setSettings({ desk: was.desk ?? null });
  }
});
