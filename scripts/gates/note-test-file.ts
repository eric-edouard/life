// Preloaded by the check's `bun test` steps, once per test file: strips forced ANSI color env injected by `--parallel`,
// and notes which file this process runs for `run-step.ts`.
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";

import { installTestColorGuard } from "./run-step";

installTestColorGuard();

const dir = process.env.LIFE_CHECK_TEST_FILES;
if (dir !== undefined && dir !== "") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${process.pid}`, Bun.main);
}
