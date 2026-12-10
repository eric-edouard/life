import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// tools/swap-life.sh, hermetic: PATH is the stub folder then /usr/bin:/bin, so the real osascript, pkill, pgrep, open
// and sleep never run; the apps and logs folders and HOME are under this run's $TMPDIR (asserted before it runs).
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function swap({
  helpersUp,
  appCrash,
}: {
  appCrash: boolean;
  helpersUp: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), "swap-life-"));
  dirs.push(root);
  const [stubs = "", apps = "", logs = "", fresh = ""] = [
    "stubs",
    "apps",
    "logs",
    "new/Life.app",
  ].map((d) => join(root, d));
  for (const dir of [stubs, logs, join(apps, "Life.app"), String(fresh)]) {
    mkdirSync(String(dir), { recursive: true });
  }
  writeFileSync(join(String(apps), "Life.app/version"), "previous");
  writeFileSync(join(String(fresh), "version"), "new");
  const calls = join(root, "calls");
  const stub = (name: string, body: string) => {
    writeFileSync(
      join(String(stubs), name),
      `#!/bin/sh\necho "${name} $*" >>'${calls}'\n${body}\n`
    );
    chmodSync(join(String(stubs), name), 0o755);
  };
  for (const name of ["osascript", "pkill", "open", "sleep"]) {
    stub(name, "exit 0");
  }
  stub("pgrep", `exit ${helpersUp ? 0 : 1}`);
  if (appCrash) {
    const day = new Date().toISOString().slice(0, 10);
    writeFileSync(
      join(String(logs), `${day}.jsonl`),
      `${JSON.stringify({ command: "app", step: "crash", time: "2999-01-01T00:00:00" })}\n`
    );
  }
  const env = {
    HOME: root,
    LIFE_APPS_DIR: String(apps),
    LIFE_LOG_DIR: String(logs),
    PATH: `${stubs}:/usr/bin:/bin`,
  };
  // Nothing outside this run's temp folder can be touched.
  for (const path of [
    env.HOME,
    env.LIFE_APPS_DIR,
    env.LIFE_LOG_DIR,
    String(stubs),
  ]) {
    expect(path.startsWith(tmpdir())).toBe(true);
  }
  expect(env.PATH).toBe(`${stubs}:/usr/bin:/bin`);
  const run = Bun.spawnSync(
    ["/bin/zsh", join(LIFE_CODE_DIR, "tools/swap-life.sh"), String(fresh)],
    { env }
  );
  return {
    code: run.exitCode,
    out: run.stdout.toString(),
    version: readFileSync(join(String(apps), "Life.app/version"), "utf8"),
  };
}

test("swap-life-rolls-back: an app crashing at start rolls back to the previous app and exits 1", () => {
  // regression case: swap-life-rolls-back
  const result = swap({ appCrash: true, helpersUp: false });
  expect(result.out).toContain("APP START CRASHED: rolling back");
  expect(result.code).toBe(1);
  expect(result.version).toBe("previous");
});

test("swap-life: healthy helpers keep the new app and exit 0", () => {
  const result = swap({ appCrash: false, helpersUp: true });
  expect(result.out).toContain("SWAP_OK");
  expect(result.code).toBe(0);
  expect(result.version).toBe("new");
});
