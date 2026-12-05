import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLifeFix, startLifeFix } from "./life-fix";
import type { T3 } from "./t3-seat";

// A Life fix on a made-up `t3` and T3 store: one new thread in his checkout, on his picker's model, briefed; nothing when off.

function fakeT3() {
  const dir = mkdtempSync(join(tmpdir(), "life-fix-"));
  const bin = join(dir, "t3");
  writeFileSync(
    bin,
    `#!/bin/sh
D="${dir}"
case "$2" in
  start) echo "$@" > "$D/started"; cat > "$D/brief"; echo '{"threadId":"t-1"}' ;;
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

test("a bug he reports starts one T3 thread in his Life checkout, on his picker's model, with the brief after Life's rules", async () => {
  const { dir, pick, t3 } = fakeT3();
  const fix = {
    model: "seat-model",
    pick,
    provider: "seatProvider",
    repo: "/made/up/life",
  };
  expect(await startLifeFix("The reply repeats itself", fix, t3)).toEqual({
    link: "https://example.test/t-1",
    thread: "t-1",
  });
  const started = readFileSync(join(dir, "started"), "utf8");
  expect(started).toContain("start /made/up/life -");
  expect(started).toContain("--branch life-fix/");
  expect(started).toContain(
    "--provider pickedProvider --model picked-model --option effort=medium"
  );
  const brief = readFileSync(join(dir, "brief"), "utf8");
  expect(brief).toContain("stay out of the code, tests, commits");
  expect(brief.endsWith("The reply repeats itself")).toBe(true);
});

test("off, on a second Life, or with T3 not answering: no thread, and the main session complains instead", async () => {
  const { t3 } = fakeT3();
  expect(readLifeFix(false)).toBeUndefined();
  await expect(startLifeFix("brief", undefined, t3)).rejects.toThrow(
    "use `complain`"
  );
  const fix = { model: "m", provider: "p", repo: "/made/up/life" };
  await expect(
    startLifeFix("brief", fix, { ...t3, bin: "/nonexistent/t3" })
  ).rejects.toThrow("does not answer");
});
