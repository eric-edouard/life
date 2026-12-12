// Preloaded by the check's `bun test` steps, once per test file: guards sync subprocess waits against Bun < 1.4.3's
// `SpawnSyncEventLoop` finalizer-drift hang (#1650), strips forced ANSI color env injected by `--parallel`, and notes
// which file this process runs for `run-step.ts`.
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import { installSpawnGuard, installTestColorGuard } from "./run-step";

installSpawnGuard();
installTestColorGuard();

const dir = process.env.LIFE_CHECK_TEST_FILES;
if (dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${process.pid}`, Bun.main);
}
