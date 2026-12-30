import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  lstatSync,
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

class StageError extends Error {}
function check(ok: unknown, stage: string) {
  if (!ok) throw new StageError(stage);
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
  if (current !== null || !["stage", "interrupt"].includes(action)) return 9;
  const key = await Bun.stdin.text();
  if (!key.trim() || !restic(root, key, ["cat", "config"])) return 3;
  await Bun.secrets.set({
    ...item,
    value: key,
    ...(platform === "win32" ? { persist: "local" as const } : {}),
  });
  if ((await Bun.secrets.get(item)) !== key) return 4;
  if (action === "interrupt") await Bun.sleep(120000);
  return 0;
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
const invoke = (action: string, slot: string, input = "") =>
  spawnSync(
    process.execPath,
    [import.meta.path, "worker", action, slot, root],
    {
      input,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: action === "interrupt" ? 15000 : 45000,
      killSignal: "SIGKILL",
    }
  );
const run = (action: string, slot: string, input = "") =>
  invoke(action, slot, input).status ?? 4;
function publish(slot: string) {
  check(run("open", slot) === 0, "fresh process unlock");
  writeFileSync(reference + ".new", slot, { flag: "wx", mode: 0o600 });
  renameSync(reference + ".new", reference);
}
const transfer = join(process.cwd(), "transfer");
const fixture = join(import.meta.dir, "../../test-data/restic-empty");
const publicPassword = "made-up-restore-password";
const sampleBytes = Buffer.from("public cross-machine recovery sample");
function prepareRepo() {
  const repo = join(root, "repo");
  for (const dir of ["keys", "snapshots", "index", "locks"])
    mkdirSync(join(repo, dir), { recursive: true });
  for (let n = 0; n < 256; n++)
    mkdirSync(join(repo, "data", n.toString(16).padStart(2, "0")), {
      recursive: true,
    });
  return repo;
}
function validateTransfer() {
  for (const entry of readdirSync(transfer, {
    recursive: true,
    encoding: "utf8",
  })) {
    const info = lstatSync(join(transfer, entry));
    const name = entry.replaceAll("\\", "/");
    check(
      info.isDirectory()
        ? /^(repo|repo\/(keys|data|locks|index|snapshots)|repo\/data\/[a-f0-9]{2})$/.test(
            name
          )
        : info.isFile() &&
            /^(reference|repo\/config|repo\/(keys|index|snapshots|data\/[a-f0-9]{2})\/[a-f0-9]{64})$/.test(
              name
            ),
      "public fixture allowlist"
    );
  }
}
function produce() {
  const repo = prepareRepo();
  for (const file of ["config", "keys"])
    cpSync(join(fixture, file), join(repo, file), { recursive: true });
  writeFileSync(join(root, "sample"), sampleBytes);
  check(
    restic(root, publicPassword, [
      "backup",
      "--host",
      "made-up-host",
      "sample",
    ]),
    "public sample"
  );
  check(run("stage", first, publicPassword) === 0, "source slot");
  publish(first);
  mkdirSync(transfer);
  cpSync(repo, join(transfer, "repo"), { recursive: true });
  cpSync(reference, join(transfer, "reference"));
  validateTransfer();
}
function consume() {
  validateTransfer();
  const original = readFileSync(join(transfer, "reference"), "utf8");
  check(
    allowed(env, platform, original) && run("open", original) === 2,
    "clean VM missing original slot"
  );
  cpSync(join(transfer, "repo"), prepareRepo(), { recursive: true });
  check(
    run("stage", first, "wrong") === 3 && run("open", first) === 2,
    "wrong password refused"
  );
  check(run("stage", first, publicPassword) === 0, "fresh VM recovery");
  publish(first);
  check(
    run("restore", active()) === 0 &&
      readFileSync(join(root, "out", "sample")).equals(sampleBytes),
    "clean machine restore"
  );
}
function nativeTrial() {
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
  const pending = join(root, "pending");
  writeFileSync(pending, second, { flag: "wx", mode: 0o600 });
  const stopped = invoke("interrupt", second, recovery);
  check(
    (stopped.error as NodeJS.ErrnoException)?.code === "ETIMEDOUT" &&
      (platform === "win32" || stopped.signal === "SIGKILL"),
    "timeout kill"
  );
  const abandoned = readFileSync(pending, "utf8");
  check(
    abandoned === second && run("open", abandoned) === 0,
    "killed worker had written slot"
  );
  check(
    active() === first && run("open", active()) === 0,
    "old reference still valid"
  );
  check(
    run("delete", abandoned) === 0 && run("open", abandoned) === 2,
    "reclaim orphan"
  );
  rmSync(pending);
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
}
try {
  if (process.argv[2] === "produce") produce();
  else if (process.argv[2] === "consume") consume();
  else nativeTrial();
} catch (error) {
  console.error(
    error instanceof StageError ? error.message : "fixture operation failed"
  );
  process.exitCode = 1;
} finally {
  const removed = slots.map(
    (slot) => run("delete", slot) === 0 && run("open", slot) === 2
  );
  rmSync(root, { recursive: true, force: true });
  check(removed.every(Boolean), "cleanup");
}
if (!process.exitCode)
  console.log(process.argv[2] ?? "native", "passed including cleanup");
