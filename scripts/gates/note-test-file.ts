// Preloaded by the check's `bun test` steps, once per test file: guards sync subprocess waits against Bun < 1.4.3's
// `SpawnSyncEventLoop` finalizer-drift hang (#1650), and notes which file this process runs for `run-step.ts`.
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import { installSpawnGuard } from "./run-step";

installSpawnGuard();

const dir = process.env.LIFE_CHECK_TEST_FILES;
if (dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${process.pid}`, Bun.main);
}
