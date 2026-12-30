import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { realTime } from "../../apps/server/src/core/clock";
import { execSyncResult } from "../shared/script-cli";

// Life.app installed on a disposable GitHub Mac, for the scripts that update it (rehearse-mac-update.ts,
// upgrade-published-mac.ts). Importing this anywhere else throws. Never print the local key, the pairing link or a token.

export const APP = "/Applications/Life.app";
export const HELPER = `${APP}/Contents/Helpers/life`;
export const SUPPORT = join(homedir(), "Library/Application Support/Life");
export const DATA = join(SUPPORT, "data");
export const STATE = join(SUPPORT, "state");
export const AGENTS = join(homedir(), "Library/LaunchAgents");
export const PUBLIC = "http://127.0.0.1:46200";
const VOICE = "http://127.0.0.1:47613";
const started = realTime();

if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.platform !== "darwin" ||
  existsSync(APP)
) {
  throw new Error("Only run on a clean, disposable Mac runner.");
}

export const say = (what: string) => {
  process.stdout.write(
    `[${Math.round((realTime() - started) / 1000)}s] ${what}\n`
  );
};
export const run = (cmd: string[], timeout = 300_000) =>
  execSyncResult(cmd, { timeout });
export const must = (cmd: string[], timeout?: number) => {
  const done = run(cmd, timeout);
  if (done.code !== 0) {
    throw new Error(
      `${cmd[0]} ${cmd[1] ?? ""} failed (${done.code}): ${done.stderr}`
    );
  }
  return done.stdout;
};
export const assert: (ok: boolean, what: string) => asserts ok = (ok, what) => {
  if (!ok) {
    throw new Error(what);
  }
};
export async function until<T>(
  what: string,
  seconds: number,
  look: () =>
    | Promise<T | false | null | undefined>
    | T
    | false
    | null
    | undefined
): Promise<T> {
  const end = realTime() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found !== false && found !== null && found !== undefined) {
      return found;
    }
    if (realTime() > end) {
      throw new Error(`timed out after ${seconds}s waiting for ${what}`);
    }
    await Bun.sleep(1000);
  }
}

const helperEnv = {
  ...process.env,
  GIT_TEMPLATE_DIR: "",
  LIFE_CODE_DIR: `${APP}/Contents/Resources/life`,
  LIFE_OWNER_DATA_DIR: DATA,
  LIFE_STATE_DIR: STATE,
  PATH: `${APP}/Contents/Helpers/tools/bin:${APP}/Contents/Helpers:${process.env.PATH}`,
};
/** To the run's log, for a failure only. */
export const tell = (text: string) => {
  process.stderr.write(`${text}\n`);
};
export const life = (args: string[]) =>
  execSyncResult([HELPER, ...args], {
    cwd: SUPPORT,
    env: helperEnv,
    timeout: 120_000,
  });
export const answerOf = (args: string[]) => {
  const done = life(args);
  assert(
    done.code === 0,
    `life ${args[0]} failed (${done.code}): ${done.stderr}`
  );
  return done.stdout.trim();
};

export const installed = () =>
  must([
    "/usr/libexec/PlistBuddy",
    "-c",
    "Print :CFBundleShortVersionString",
    `${APP}/Contents/Info.plist`,
  ]).trim();
export const statusOf = async (url: string, init?: RequestInit) => {
  try {
    const answer = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(5000),
    });
    return { status: answer.status, text: await answer.text() };
  } catch {
    return undefined;
  }
};
export const pidsOf = (pattern: string) =>
  run(["pgrep", "-f", pattern]).stdout.split("\n").filter(Boolean).map(Number);
export const voicePid = async () =>
  (await statusOf(VOICE))
    ? // 0.14.0's was a program of its own.
      pidsOf(
        `^${APP}/Contents/Helpers/((bun|life) .*/voice-server/index\\.js|voice-server)`
      )[0]
    : undefined;

/** Installs `zip` and sets Life up for a made-up owner. A runner is too small for local speech, and the voice server then
 * runs only for recordings that exist already. */
export function setUp(zip: string) {
  must(["ditto", "-x", "-k", zip, "/Applications"]);
  mkdirSync(join(SUPPORT, "voice"), { recursive: true });
  answerOf("init --name Avery --engine codex --language English".split(" "));
  // This release enables reporting on first launch unless it already has a refusal.
  if (installed() === "1.7.0") {
    for (const kind of ["setup", "analytics", "diagnostics"]) {
      answerOf([
        "settings",
        "set",
        `reporting.${kind}`,
        "false",
        "--said",
        "rehearsal",
        "--yes",
      ]);
    }
  }
  writeFileSync(join(SUPPORT, "voice/archive.sqlite"), "");
  answerOf(["voice", "start"]);
}

/** A file's last lines, to the run's log. */
export const show = (file: string) => {
  if (existsSync(file)) {
    tell(
      `--- ${file}\n${readFileSync(file, "utf8").split("\n").slice(-40).join("\n")}`
    );
  }
};

/** What runs, what launchd holds and what Life and macOS logged, for a failure. */
export function reportMac() {
  tell(
    run(["pgrep", "-fl", "Life.app|LifeRecovery|Autoupdate|Updater"]).stdout
  );
  tell(run(["df", "-h", "/"]).stdout);
  tell(
    run(["launchctl", "list"])
      .stdout.split("\n")
      .filter((line) => /life/iu.test(line))
      .join("\n")
  );
  tell(
    run(
      [
        "log",
        "show",
        "--last",
        "10m",
        "--style",
        "compact",
        "--predicate",
        'subsystem BEGINSWITH "app.life" OR process == "LifeRecovery" OR process == "Autoupdate" OR (process == "Life" AND eventMessage CONTAINS[c] "sparkle") OR (process IN {"tccd", "syspolicyd", "launchd"} AND eventMessage CONTAINS[c] "life")',
      ],
      60_000
    )
      .stdout.split("\n")
      .slice(-400)
      .join("\n")
  );
  const logs = join(homedir(), "Library/Logs");
  for (const name of readdirSync(logs).filter((file) =>
    /^life.*\.log$/u.test(file)
  )) {
    show(join(logs, name));
  }
}

/** Asks Life to quit as Sparkle does, which needs no permission to control another app, and waits for its helpers too. */
export async function quit() {
  must(
    [
      "osascript",
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationsWithBundleIdentifier("app.life.mac").js.map((app) => app.terminate)',
    ],
    30_000
  );
  await until(
    "Life to quit",
    90,
    () =>
      pidsOf(
        `^${APP}/Contents/(MacOS/Life|Helpers/life (gateway|watch|archive|chat-sync|agent-service))`
      ).length === 0
  );
}

/** The runner as it was, so the signed rehearsal can run a second mode where its builds must stay. */
export async function cleanUp() {
  await quit().catch(() => tell("Life didn't quit when asked"));
  for (const name of readdirSync(AGENTS).filter((file) =>
    /^(?:com\.ericedouard\.life|app\.life\.mac)\./u.test(file)
  )) {
    run([
      "launchctl",
      "bootout",
      `gui/${process.getuid?.()}/${name.replace(/\.plist$/u, "")}`,
    ]);
    rmSync(join(AGENTS, name));
  }
  run(["pkill", "-f", `^${APP}/`]);
  await until(
    "Life to stop",
    90,
    () => pidsOf(`^${APP}/Contents/`).length === 0
  );
  for (const left of [
    APP,
    SUPPORT,
    join(homedir(), "Library/Caches/app.life.mac"),
  ]) {
    rmSync(left, { force: true, recursive: true });
  }
  run(["defaults", "delete", "app.life.mac"]);
}
