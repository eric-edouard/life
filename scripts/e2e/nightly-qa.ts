// Nightly full regression and E2E sweep (`bun scripts/e2e/nightly-qa.ts [run|status|install|release-check <sha>]`):
// Runs `bun run check --full`, `bun run e2e:phone`, and (when phone, desk, or host code changed since the last green
// demo) `bun run e2e:demo`, both its scenarios, in a clean temporary worktree of `origin/main`. Logs each run to
// `derived/check/nightly-qa.jsonl` and delivers a failure report through Life's `sendReport` only on failure.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { cliEnv } from "@life/server/src/core/cli-env";
import { iso, realTime } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { exec, execOk } from "@life/server/src/core/proc";
import { sendReport } from "@life/server/src/host/outputs/report";
import {
  launchdDomain,
  plistOf,
} from "@life/server/src/host/platform/launchd-mac";
import { isPhoneFile } from "../gates/check-scope";
import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";

const STATE_DIR = join(homedir(), ".local/state/life-nightly-qa");
const LOG_FILE = "derived/check/nightly-qa.jsonl";
const LABEL = "com.ericedouard.life-nightly-qa";
const STEP_TIMEOUT_MS = 45 * 60_000;

export interface NightlyRecord {
  at: string;
  demoSha?: string;
  failedStep?: string;
  ok: boolean;
  sha: string;
  steps: Record<string, { code: number; seconds: number }>;
}

/** Whether `e2e:demo` should run: true when no prior demo SHA exists or phone, desk, or host files changed since it. */
export const shouldRunDemo = (
  lastDemoSha: string | null,
  changedSinceLastDemo: string[]
) =>
  !lastDemoSha ||
  changedSinceLastDemo.some(
    (f) =>
      isPhoneFile(f) ||
      f.startsWith("apps/server/src/desk/") ||
      f.startsWith("apps/server/src/host/")
  );

/** Reads the most recent nightly records from `file` (ignoring blank or malformed lines). */
export function readNightlyLog(file = LOG_FILE): NightlyRecord[] {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        const value = JSON.parse(line) as NightlyRecord | null;
        return value &&
          typeof value.sha === "string" &&
          typeof value.ok === "boolean"
          ? [value]
          : [];
      } catch {
        return [];
      }
    });
}

/** The most recent SHA where `e2e:demo` passed, or null. */
export const lastPassedDemoSha = (records: NightlyRecord[]) =>
  records.findLast((r) => r.demoSha)?.demoSha ?? null;

/** A failed nightly veto applies only to the exact release SHA; absence never delays a release. */
export const hasNightlyFailedAt = (
  records: NightlyRecord[],
  sha: string
): boolean => records.findLast((record) => record.sha === sha)?.ok === false;

export async function runCmd(cmd: string[], cwd: string) {
  const started = performance.now();
  const proc = await exec(cmd, {
    cwd,
    env: cliEnv(),
    timeout: STEP_TIMEOUT_MS,
  });
  return {
    code: proc.code,
    output: maskCredentials(proc.stdout + proc.stderr),
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
  };
}

const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Launch without a login shell; only the executable search path is needed. */
export const nightlyArgs = (bun = process.execPath): string[] => [
  "/usr/bin/env",
  `PATH=${dirname(bun)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  bun,
  "scripts/e2e/nightly-qa.ts",
  "run",
];

async function installAgent(repo: string) {
  mkdirSync(STATE_DIR, { recursive: true });
  const { path, text } = plistOf(
    { label: LABEL, output: join(STATE_DIR, "agent.log") },
    repo,
    nightlyArgs(),
    {
      calendar: { hour: 3, minute: 30 },
    }
  );
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
  writeFileSync(path, text);
  await exec(["launchctl", "bootout", `${launchdDomain()}/${LABEL}`]);
  const boot = await exec(["launchctl", "bootstrap", launchdDomain(), path]);
  if (boot.code !== 0) {
    console.error(boot.stderr);
    process.exit(1);
  }
  console.log(`installed ${LABEL} (daily at 03:30)`);
}

async function runNightly(repo: string) {
  const steps: Record<string, { code: number; seconds: number }> = {};
  let sha = "unknown";
  let wt = "";
  let failedStep: string | undefined;
  let failureTail = "";
  let demoSha: string | undefined;

  try {
    gitOut(repo, ["fetch", "-q", "origin", "main"]);
    sha = gitOut(repo, ["rev-parse", "origin/main"]);
    const history = readNightlyLog(join(repo, LOG_FILE));
    const lastDemo = lastPassedDemoSha(history);
    const changedSinceDemo = lastDemo
      ? gitOut(repo, ["diff", "--name-only", lastDemo, sha])
          .split("\n")
          .filter(Boolean)
      : [];
    const runDemo = shouldRunDemo(lastDemo, changedSinceDemo);

    wt = `/private/tmp/life-nightly-qa-${sha.slice(0, 8)}`;
    rmSync(wt, { force: true, recursive: true });
    gitOut(repo, ["worktree", "add", "--detach", wt, sha]);

    const plan: [string, string[]][] = [
      ["install", ["bun", "install", "--ignore-scripts"]],
      ["check --full", ["bun", "run", "check", "--full"]],
      ["e2e:phone", ["bun", "run", "e2e:phone"]],
      ...(runDemo
        ? ([
            ["e2e:demo", ["bun", "run", "e2e:demo"]],
            ["e2e:demo onboarding", ["bun", "run", "e2e:demo", "onboarding"]],
          ] as [string, string[]][])
        : []),
    ];
    for (const [name, cmd] of plan) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential steps on the clean worktree
      const res = await runCmd(cmd, wt);
      steps[name] = { code: res.code, seconds: res.seconds };
      if (res.code !== 0) {
        failedStep = name;
        failureTail = res.output.trim().split("\n").slice(-30).join("\n");
        break;
      }
      // Green once both scenarios passed.
      if (name === "e2e:demo onboarding") {
        demoSha = sha;
      }
    }
  } catch (error) {
    failedStep = "setup";
    failureTail = error instanceof Error ? error.message : String(error);
  } finally {
    if (wt) {
      git(repo, ["worktree", "remove", "--force", wt]);
      rmSync(wt, { force: true, recursive: true });
    }
  }

  const record: NightlyRecord = {
    at: iso(realTime()),
    ...(demoSha ? { demoSha } : {}),
    ...(failedStep ? { failedStep } : {}),
    ok: !failedStep,
    sha,
    steps,
  };
  mkdirSync(join(repo, "derived/check"), { recursive: true });
  appendFileSync(join(repo, LOG_FILE), `${JSON.stringify(record)}\n`);
  console.log(JSON.stringify(record));

  if (failedStep) {
    const subject = `Life nightly QA failed: ${failedStep} (${sha.slice(0, 8)})`;
    const text = `Step "${failedStep}" failed on origin/main (${sha.slice(0, 8)}).\n\nLast lines:\n${failureTail}`;
    await sendReport(`nightly-qa/${sha.slice(0, 8)}/${failedStep}`, {
      html: `<pre>${escapeHtml(text)}</pre>`,
      subject,
      text,
    });
    process.exit(1);
  }
}

if (import.meta.main) {
  const repo = process.cwd();
  const {
    positionals: [cmd = "run", sha = ""],
  } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "usage: bun scripts/e2e/nightly-qa.ts [run|status|install|release-check <sha>]",
  });
  if (cmd === "release-check") {
    if (!sha || gitOut(repo, ["rev-parse", "HEAD"]) !== sha) {
      throw new Error("release checkout does not match the candidate SHA");
    }
    if (hasNightlyFailedAt(readNightlyLog(join(repo, LOG_FILE)), sha)) {
      throw new Error("nightly QA failed on the release SHA");
    }
    await execOk(["bun", "test", "scripts/e2e/e2e-key-flows.test.ts"], {
      cwd: repo,
    });
  } else if (cmd === "status") {
    for (const r of readNightlyLog(join(repo, LOG_FILE)).slice(-5)) {
      console.log(JSON.stringify(r));
    }
  } else if (cmd === "install") {
    await installAgent(repo);
  } else if (cmd === "run") {
    await runNightly(repo);
  } else {
    console.error(
      "usage: bun scripts/e2e/nightly-qa.ts [run|status|install|release-check <sha>]"
    );
    process.exit(1);
  }
}
