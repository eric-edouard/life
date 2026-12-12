import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

for (const [label, free, swap] of [
  ["low memory", 9, 0],
  ["high swap", 75, 20_001],
] as const) {
  test(`default slots still block on ${label}`, async () => {
    using state = testWorkspace();
    memoryShims(state.path, free, swap);
    // A holder in slot 1 must not hide the guard while two slots are free.
    mkdirSync(join(state.path, "check.lock"));
    writeFileSync(join(state.path, "check.lock/pid"), `${process.pid}\n`);
    const job = queuedJob(state.path);
    try {
      await readUntil(job.stderr, "guard=mem/swap/release/land");
      memoryShims(state.path);
      await readUntil(job.stdout, "READY");
      await finishJob(job);
    } finally {
      job.kill();
      await job.exited;
    }
  }, 30_000);
}
