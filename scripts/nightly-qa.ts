// Nightly full regression and E2E sweep (`bun scripts/nightly-qa.ts [run|status|install <mail-to>]`):
// Runs `bun run check --full`, `bun run e2e:phone`, and (when phone/desk code changed since the last green demo)
// `bun run e2e:demo` in a clean temporary worktree of `origin/main`. Logs each run to `derived/check/nightly-qa.jsonl`
// and mails the owner via Resend only on failure.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { iso, realTime } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/proc";

const STATE_DIR = join(homedir(), ".local/state/life-nightly-qa");
const MAIL_FILE = join(STATE_DIR, "mail-to");
const LOG_FILE = "derived/check/nightly-qa.jsonl";
const LABEL = "com.ericedouard.life-nightly-qa";
const DEMO_PATHS = /^(?:apps\/voice\/apps\/ios\/|apps\/server\/src\/desk\/)/;

export interface NightlyRecord {
  at: string;
  demoSha?: string;
  failedStep?: string;
  ok: boolean;
  sha: string;
  steps: Record<string, { code: number; seconds: number }>;
}

/** Whether `e2e:demo` should run: true when no prior demo SHA exists or phone/desk files changed since it. */
export const shouldRunDemo = (
  lastDemoSha: string | null,
  changedSinceLastDemo: string[]
) => !lastDemoSha || changedSinceLastDemo.some((f) => DEMO_PATHS.test(f));

/** Reads the most recent nightly records from `file` (ignoring blank or malformed lines). */
export function readNightlyLog(file = LOG_FILE): NightlyRecord[] {
  if (!existsSync(file)) {
    return [];
  }
  const records: NightlyRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      records.push(JSON.parse(line) as NightlyRecord);
    } catch {
      // Ignore partial lines.
    }
  }
  return records;
}

/** The most recent SHA where `e2e:demo` passed, or null. */
export const lastPassedDemoSha = (records: NightlyRecord[]) =>
  records.findLast((r) => r.demoSha)?.demoSha ?? null;

function runCmd(cmd: string[], cwd: string) {
  const started = performance.now();
  const proc = Bun.spawnSync(cmd, { cwd, stderr: "pipe", stdout: "pipe" });
  return {
    code: proc.exitCode,
    output: proc.stdout.toString() + proc.stderr.toString(),
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
  };
}

function sendFailureMail(subject: string, text: string) {
  const to =
    process.env.LIFE_NIGHTLY_MAIL_TO ??
    (existsSync(MAIL_FILE) ? readFileSync(MAIL_FILE, "utf8").trim() : "");
  const apiKey = process.env.RESEND_PERSONAL_API_KEY;
  if (!(to && apiKey)) {
    console.error("nightly-qa: skipped failure email (missing mail-to or key)");
    return;
  }
  Bun.spawnSync(
    [
      "resend",
      "emails",
      "send",
      "--from",
      "Claude <alerts@send.ericedouard.com>",
      "--to",
      to,
      "--subject",
      subject,
      "--text",
      text,
    ],
    { env: { ...process.env, RESEND_API_KEY: apiKey } }
  );
}

function installAgent(mailTo: string, repo: string) {
  if (!mailTo.includes("@")) {
    console.error("usage: bun scripts/nightly-qa.ts install <mail-to>");
    process.exit(1);
  }
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(MAIL_FILE, `${mailTo}\n`);
  const plist = join(homedir(), `Library/LaunchAgents/${LABEL}.plist`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>source ~/.zshrc >/dev/null 2>&1; cd '${repo}' &amp;&amp; bun scripts/nightly-qa.ts run</string>
  </array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>${STATE_DIR}/agent.log</string>
  <key>StandardErrorPath</key><string>${STATE_DIR}/agent.log</string>
</dict></plist>
`;
  writeFileSync(plist, xml);
  const uid = process.getuid?.() ?? 501;
  Bun.spawnSync(["launchctl", "bootout", `gui/${uid}/${LABEL}`]);
  const boot = Bun.spawnSync(["launchctl", "bootstrap", `gui/${uid}`, plist]);
  if (boot.exitCode !== 0) {
    console.error(boot.stderr.toString());
    process.exit(1);
  }
  console.log(`installed ${LABEL} (daily at 03:30)`);
}

function runNightly(repo: string) {
  gitOut(repo, ["fetch", "-q", "origin", "main"]);
  const sha = gitOut(repo, ["rev-parse", "origin/main"]);
  const history = readNightlyLog(join(repo, LOG_FILE));
  const lastDemo = lastPassedDemoSha(history);
  const changedSinceDemo = lastDemo
    ? gitOut(repo, ["diff", "--name-only", lastDemo, sha])
        .split("\n")
        .filter(Boolean)
    : [];
  const runDemo = shouldRunDemo(lastDemo, changedSinceDemo);

  const wt = `/private/tmp/life-nightly-qa-${sha.slice(0, 8)}`;
  rmSync(wt, { force: true, recursive: true });
  gitOut(repo, ["worktree", "add", "--detach", wt, sha]);

  const steps: Record<string, { code: number; seconds: number }> = {};
  let failedStep: string | undefined;
  let failureTail = "";
  let demoSha: string | undefined;

  try {
    const plan: [string, string[]][] = [
      ["install", ["bun", "install", "--ignore-scripts"]],
      ["check --full", ["bun", "run", "check", "--full"]],
      ["e2e:phone", ["bun", "run", "e2e:phone"]],
      ...(runDemo
        ? ([["e2e:demo", ["bun", "run", "e2e:demo"]]] as [string, string[]][])
        : []),
    ];
    for (const [name, cmd] of plan) {
      const res = runCmd(cmd, wt);
      steps[name] = { code: res.code, seconds: res.seconds };
      if (res.code !== 0) {
        failedStep = name;
        failureTail = res.output.trim().split("\n").slice(-30).join("\n");
        break;
      }
      if (name === "e2e:demo") {
        demoSha = sha;
      }
    }
  } finally {
    Bun.spawnSync(["git", "-C", repo, "worktree", "remove", "--force", wt]);
    rmSync(wt, { force: true, recursive: true });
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
    sendFailureMail(
      `Life nightly QA failed: ${failedStep} (${sha.slice(0, 8)})`,
      `Step "${failedStep}" failed on origin/main (${sha.slice(0, 8)}).\n\nLast lines:\n${failureTail}`
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  const repo = process.cwd();
  const [cmd = "run", arg = ""] = process.argv.slice(2);
  if (cmd === "status") {
    for (const r of readNightlyLog(join(repo, LOG_FILE)).slice(-5)) {
      console.log(JSON.stringify(r));
    }
  } else if (cmd === "install") {
    installAgent(arg, repo);
  } else if (cmd === "run") {
    runNightly(repo);
  } else {
    console.error(
      "usage: bun scripts/nightly-qa.ts [run|status|install <mail-to>]"
    );
    process.exit(1);
  }
}
