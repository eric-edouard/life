import process from "node:process";

export function ghEnv() {
  const { GITHUB_TOKEN: _gt, GH_TOKEN: _gh, ...env } = process.env;
  return env;
}

export function runGh(args: string[]) {
  return Bun.spawnSync(["gh", ...args], {
    env: ghEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
}

export function readGhJson<T>(args: string[], label: string): T {
  const view = runGh(args);
  if (view.exitCode !== 0) {
    console.error(view.stderr.toString().trim() || `gh ${label} failed`);
    process.exit(view.exitCode || 1);
  }
  return JSON.parse(view.stdout.toString()) as T;
}
