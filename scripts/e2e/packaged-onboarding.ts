// Throwaway branch: the setup windows, clicked through on this clean Mac.
import { resolve } from "node:path";
const app = resolve(Bun.argv[2] ?? "", "../../..");
const ax = `${process.env.RUNNER_TEMP}/ax`;
for (const cmd of [["swiftc", "-O", "scratch/ax.swift", "-o", ax], ["python3", "-u", "scratch/walk.py", app]]) {
  const run = Bun.spawnSync(cmd, { stdio: ["ignore", "inherit", "inherit"] });
  if (run.exitCode !== 0) process.exit(run.exitCode ?? 1);
}
