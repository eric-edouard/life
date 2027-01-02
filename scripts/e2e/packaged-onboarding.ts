// Throwaway branch: the published, signed app on this clean Mac.
const T = process.env.RUNNER_TEMP ?? "", ax = `${T}/ax`;
for (const cmd of [
  ["curl", "-fsSL", "--retry", "3", "-o", `${T}/life.zip`, "https://github.com/eric-edouard/life/releases/download/v1.11.0/Life-1.11.0.zip"],
  ["ditto", "-x", "-k", `${T}/life.zip`, `${T}/pub`],
  ["codesign", "-dv", `${T}/pub/Life.app/Contents/Helpers/life-screen`],
  ["swiftc", "-O", "scratch/ax.swift", "-o", ax],
  ["python3", "-u", "scratch/walk.py", `${T}/pub/Life.app`],
]) {
  const run = Bun.spawnSync(cmd, { stdio: ["ignore", "inherit", "inherit"] });
  if (run.exitCode !== 0) process.exit(run.exitCode ?? 1);
}
