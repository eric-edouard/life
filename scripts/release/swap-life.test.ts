import { afterEach, describe, expect, test as it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  wrongVersion = false,
  interrupted = false,
  disabled = false,
  stubbornCatalyst = false,
}: {
  appCrash: boolean;
  helpersUp: boolean;
  wrongVersion?: boolean;
  interrupted?: boolean;
  disabled?: boolean;
  stubbornCatalyst?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), "swap-life-"));
  dirs.push(root);
  const [stubs = "", apps = "", logs = "", fresh = ""] = [
    "stubs",
    "apps",
    "logs",
    "new/Life.app",
  ].map((d) => join(root, d));
  for (const dir of [
    stubs,
    logs,
    join(root, "Library/Application Support/Life/state/desk"),
    join(apps, "Life.app"),
    fresh,
    ...(interrupted
      ? [join(root, "Library/Application Support/Life/naming-in-progress")]
      : []),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(apps, "Life.app/version"), "previous");
  writeFileSync(join(fresh, "version"), "new");
  const calls = join(root, "calls");
  const functions: string[] = [];
  const stub = (name: string, body: string) => {
    functions.push(
      `${name}() { echo "${name} $*" >>'${calls}'\n${body.replaceAll("exit ", "return ")}\n}`
    );
    writeFileSync(
      join(stubs, name),
      `#!/bin/sh\necho "${name} $*" >>'${calls}'\n${body}\n`
    );
    chmodSync(join(stubs, name), 0o755);
  };
  for (const name of ["osascript", "pkill", "open", "sleep"]) {
    stub(name, "exit 0");
  }
  stub(
    "plutil",
    `case "$*" in *settings.json*) echo ${disabled ? "true" : "false"} ;; *new/Life.app*) echo new ;; *) value=$(cat '${apps}/Life.app/version'); if [ "$value" = new ] && [ "${wrongVersion}" = true ]; then echo wrong; else echo "$value"; fi ;; esac`
  );
  // App Management denies writes inside a registered /Applications bundle (20 Dec 2026): never copy into $APPS.
  stub("ditto", `case "$2" in '${apps}'*) exit 1 ;; esac; cp -R "$1" "$2"`);
  stub(
    "pgrep",
    `version=$(cat '${apps}/Life.app/version')
case "$*" in
 *Contents/Helpers/Life\\\\.app/*) exit ${stubbornCatalyst ? 0 : 1} ;;
 *"life archive("*|*"life watch"*) [ "$version" = previous ] || exit ${helpersUp ? 0 : 1} ;;
 *"life desk("*) [ "$version" = previous ] && [ "${disabled}" = false ] ;;
 *"life agent-service("*) [ "$version" = new ] && [ "${disabled}" = false ] && [ "${helpersUp}" = true ] ;;
 *) exit 1 ;;
esac`
  );
  if (appCrash) {
    const day = new Date().toISOString().slice(0, 10);
    writeFileSync(
      join(logs, `${day}.jsonl`),
      `${JSON.stringify({ command: "app", step: "crash", time: "2999-01-01T00:00:00" })}\n`
    );
  }

  const env = {
    HOME: root,
    LIFE_APPS_DIR: apps,
    LIFE_LOG_DIR: logs,
    PATH: `${stubs}:/usr/bin:/bin`,
  };
  // Nothing outside this run's temp folder can be touched.
  for (const path of [env.HOME, env.LIFE_APPS_DIR, env.LIFE_LOG_DIR, stubs]) {
    expect(path.startsWith(tmpdir())).toBe(true);
  }
  expect(env.PATH).toBe(`${stubs}:/usr/bin:/bin`);
  const run = Bun.spawnSync(
    [
      "/bin/zsh",
      "-c",
      `${functions.join("\n")}\nsource "$1" "$2"`,
      "swap-test",
      join(LIFE_CODE_DIR, "tools/swap-life.sh"),
      fresh,
    ],
    { env }
  );
  const callLines = existsSync(calls)
    ? readFileSync(calls, "utf-8").split("\n")
    : [];
  const norm = (line: string) =>
    line
      .replaceAll(apps.replaceAll(".", "\\."), "APPS")
      .replaceAll(apps, "APPS");
  return {
    apps: readdirSync(apps).filter((name) => name.endsWith(".app")),
    code: run.exitCode,
    opens: callLines.filter((line) => line.startsWith("open ")).map(norm),
    out: run.stdout.toString(),
    pgreps: callLines.filter((line) => line.startsWith("pgrep ")).map(norm),
    pkills: callLines.filter((line) => line.startsWith("pkill ")).map(norm),
    version: readFileSync(join(apps, "Life.app/version"), "utf-8"),
  };
}

describe("application switch", (): void => {
  it("swap-life-rolls-back: an app crashing at start rolls back to the previous app and exits 1", () => {
    // regression case: swap-life-rolls-back
    const result = swap({ appCrash: true, helpersUp: false });
    expect(result.out).toContain("APP START CRASHED: rolling back");
    expect(result.code).toBe(1);
    expect(result.version).toBe("previous");
  });

  it("launch-by-machine: a swap and its rollback both start Life in the background, marked as no person's launch", () => {
    // regression case: launch-by-machine (a window over the owner's work on every update)
    const quiet = "open -g APPS/Life.app --args --by-machine";
    expect(swap({ appCrash: false, helpersUp: true }).opens).toEqual([quiet]);
    expect(swap({ appCrash: true, helpersUp: false }).opens).toEqual([
      quiet,
      quiet,
    ]);
  });

  it("accepts a disabled agent service without waiting for it", (): void => {
    expect(
      swap({ helpersUp: true, appCrash: false, disabled: true }).code
    ).toBe(0);
  });
  it("swap-life: healthy helpers keep the new app and exit 0", () => {
    const result = swap({ appCrash: false, helpersUp: true });
    expect(result.out).toContain("SWAP_OK");
    expect(result.code).toBe(0);
    expect(result.version).toBe("new");
  });

  it("swap-life-one-app: the kept copy is no app macOS could start for a setup link", () => {
    // regression case: swap-life-one-app (23 Dec 2026: a link started the kept copy on the live data)
    expect(swap({ appCrash: false, helpersUp: true }).apps).toEqual([
      "Life.app",
    ]);
  });

  it("swap-life-rolls-back: a mismatched bundle version restores the previous app", () => {
    const result = swap({
      appCrash: false,
      helpersUp: true,
      wrongVersion: true,
    });
    expect(result.code).toBe(1);
    expect(result.version).toBe("previous");
    expect(result.out).toContain("BUNDLE VERSION MISMATCH");
  });

  it("swap-life-terminates-catalyst: swap and rollback match exact escaped path (no LifeXapp) and SIGKILL stubborn clients", () => {
    const termKill =
      "pkill -TERM -f ^APPS/Life\\.app/Contents/Helpers/Life\\.app/";
    const forceKill =
      "pkill -KILL -f ^APPS/Life\\.app/Contents/Helpers/Life\\.app/";

    // Normal exit: sends SIGTERM, checks pgrep, never escalates to SIGKILL.
    const clean = swap({ appCrash: false, helpersUp: true });
    expect(clean.pkills).toContain(termKill);
    expect(clean.pkills).not.toContain(forceKill);

    // Exact regex check: escaped dots match the embedded Catalyst binary and reject LifeXapp lookalikes.
    const pattern = new RegExp("^APPS/Life\\.app/Contents/Helpers/Life\\.app/");
    expect(
      pattern.test(
        "APPS/Life.app/Contents/Helpers/Life.app/Contents/MacOS/Life"
      )
    ).toBe(true);
    expect(
      pattern.test(
        "APPS/LifeXapp/Contents/Helpers/Life.app/Contents/MacOS/Life"
      )
    ).toBe(false);
    expect(
      pattern.test(
        "APPS/Life.app/Contents/Helpers/LifeXapp/Contents/MacOS/Life"
      )
    ).toBe(false);

    // Stubborn client: bounded wait after SIGTERM escalates to SIGKILL on both swap and rollback.
    const stubborn = swap({
      appCrash: true,
      helpersUp: false,
      stubbornCatalyst: true,
    });
    expect(stubborn.pkills.filter((line) => line === termKill)).toHaveLength(2);
    expect(stubborn.pkills.filter((line) => line === forceKill)).toHaveLength(
      2
    );
  });

  it("swap-life-rolls-back: never start an older app over interrupted data", (): void => {
    const result = swap({
      appCrash: true,
      helpersUp: false,
      interrupted: true,
    });
    expect(result.out).toContain("SWAP_RECOVERY_REQUIRED");
    expect(result.code).toBe(1);
    expect(result.version).toBe("new");
  });
});
