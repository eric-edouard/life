import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

function allowed(env: NodeJS.ProcessEnv, platform: string, service: string) {
  return (
    env.GITHUB_ACTIONS === "true" &&
    env.RUNNER_ENVIRONMENT === "github-hosted" &&
    env.DISPOSABLE_TEST === "native-recovery" &&
    ["darwin", "win32"].includes(platform) &&
    /^\d+$/.test(env.GITHUB_RUN_ID ?? "") &&
    /^life-cred-exp-\d+-[a-f0-9]{32}$/.test(service) &&
    service.split("-")[3] === env.GITHUB_RUN_ID
  );
}

function check(ok: unknown, stage: string) {
  if (!ok) throw new Error(stage);
}
const env = process.env;
const platform = process.platform;
const sample = {
  GITHUB_RUN_ID: "1",
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  DISPOSABLE_TEST: "native-recovery",
};
const service = "life-cred-exp-1-" + "a".repeat(32);
for (const os of ["win32", "darwin"]) {
  check(allowed(sample, os, service), "positive guard");
  for (const [k, v] of Object.entries({
    GITHUB_ACTIONS: "false",
    RUNNER_ENVIRONMENT: "self-hosted",
    DISPOSABLE_TEST: "",
    GITHUB_RUN_ID: "2",
  }))
    check(!allowed({ ...sample, [k]: v }, os, service), "negative guard");
  for (const name of ["Life", "life.backup-key", service + "a", ""])
    check(!allowed(sample, os, name), "namespace");
}
check(!allowed(sample, "linux", service), "platform");
if (process.argv[2] === "guards") process.exit(0);

function restic(root: string, key: string, args: string[]) {
  const result = spawnSync(
    join(root, "..", platform === "win32" ? "restic.exe" : "restic"),
    ["--no-cache", ...args],
    {
      cwd: root,
      timeout: 30000,
      killSignal: "SIGKILL",
      stdio: "ignore",
      env: {
        SystemRoot: env.SystemRoot,
        WINDIR: env.WINDIR,
        TEMP: root,
        TMP: root,
        HOME: root,
        RESTIC_REPOSITORY: join(root, "repo"),
        RESTIC_PASSWORD: key,
      },
    }
  );
  return result.status === 0;
}
async function worker(action: string, slot: string, root: string) {
  if (!allowed(env, platform, slot)) return 9;
  const item = { service: slot, name: "fixture" };
  if (action === "delete") {
    await Bun.secrets.delete(item);
    return 0;
  }
  const current = await Bun.secrets.get(item);
  if (action === "open")
    return current === null
      ? 2
      : restic(root, current, ["cat", "config"])
        ? 0
        : 3;
  if (action === "restore")
    return current &&
      restic(root, current, ["restore", "latest", "--target", "out"])
      ? 0
      : 3;
  if (current !== null || action !== "stage") return 9;
  const key = await Bun.stdin.text();
  if (!key.trim() || !restic(root, key, ["cat", "config"])) return 3;
  await Bun.secrets.set({
    ...item,
    value: key,
    ...(platform === "win32" ? { persist: "local" as const } : {}),
  });
  return (await Bun.secrets.get(item)) === key ? 0 : 4;
}
if (process.argv[2] === "worker") {
  try {
    process.exit(
      await worker(process.argv[3]!, process.argv[4]!, process.argv[5]!)
    );
  } catch {
    process.exit(4);
  }
}

const slots = Array.from(
  { length: 3 },
  () =>
    "life-cred-exp-" + env.GITHUB_RUN_ID + "-" + randomBytes(16).toString("hex")
);
check(
  slots.every((s) => allowed(env, platform, s)),
  "requires disposable hosted runner"
);
const [first, second, third] = slots as [string, string, string];
const root = mkdtempSync(join(process.cwd(), "proof-"));
const reference = join(root, "reference");
const active = () => readFileSync(reference, "utf8");
const run = (action: string, slot: string, input = "") =>
  spawnSync(
    process.execPath,
    [import.meta.path, "worker", action, slot, root],
    {
      input,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 45000,
      killSignal: "SIGKILL",
    }
  ).status ?? 4;
function publish(slot: string) {
  check(run("open", slot) === 0, "fresh process unlock");
  writeFileSync(reference + ".new", slot, { flag: "wx", mode: 0o600 });
  renameSync(reference + ".new", reference);
}
try {
  const recovery = randomBytes(32).toString("base64url");
  const content = randomBytes(64);
  writeFileSync(join(root, "sample"), content);
  check(
    restic(root, recovery, ["init"]) &&
      restic(root, recovery, ["backup", "sample"]),
    "fixture"
  );
  check(run("open", first) === 2, "initial absent");
  check(run("stage", first, recovery) === 0, "native creation");
  publish(first);
  check(
    run("stage", second, " ") === 3 &&
      run("stage", second, "wrong") === 3 &&
      run("open", second) === 2,
    "wrong key refusal"
  );
  check(run("stage", second, recovery) === 0, "interrupted stage");
  check(
    active() === first && run("open", active()) === 0,
    "old reference still valid"
  );
  check(
    run("delete", second) === 0 && run("open", second) === 2,
    "reclaim orphan"
  );
  check(run("stage", second, recovery) === 0, "retry");
  publish(second);
  check(
    run("delete", first) === 0 &&
      run("delete", second) === 0 &&
      run("open", active()) === 2,
    "lost slot"
  );
  check(run("stage", third, recovery) === 0, "independent recovery");
  publish(third);
  check(
    run("restore", active()) === 0 &&
      readFileSync(join(root, "out", "sample")).equals(content),
    "restore bytes"
  );
} finally {
  const removed = slots.map(
    (slot) => run("delete", slot) === 0 && run("open", slot) === 2
  );
  rmSync(root, { recursive: true, force: true });
  check(removed.every(Boolean), "cleanup");
}
console.log(
  "Native creation, restart, refusal, interruption, retry, slot loss, recovery, restore and cleanup passed"
);
