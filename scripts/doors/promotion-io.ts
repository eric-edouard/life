// The promoter's real IO, from the trusted production checkout it runs in: git, gh, the publisher, the local private
// check on a detached candidate worktree, the formatter-only autofix, the agent launcher and mail.
import { appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { clock } from "@life/server/src/core/clock";

import { INTERRUPTED_CHECK } from "../gates/check-interruption";
import { execSyncResult } from "../shared/script-cli";
import { readPushed } from "./merge-trace";

const ROOT = join(import.meta.dir, "../..");

/** Everything the promoter does outside its own state files. Tests pass a fake. */
interface Io {
  /** Starts one agent through the private launcher (LIFE_PROMOTION_AGENT), which picks its model for the role. */
  agent: (brief: string, title: string, role: AgentRole) => Promise<string>;
  /** Formatters only on the files base..candidate changed, landed through main's door (no model). */
  autofix: (
    base: string,
    candidate: string
  ) => Promise<{ landed: string; patch: string }>;
  common: string;
  gh: (
    args: string[],
    timeoutMs?: number
  ) => { code: number; stdout: string; stderr: string };
  git: (args: string[], cwd?: string, timeoutMs?: number, env?: Env) => string;
  gitOk: (args: string[]) => boolean;
  /** The owner's own build Mac can answer for the Swift checks (LIFE_PROMOTION_SWIFT, promotion-swift.ts). */
  hasSwiftMac: boolean;
  localCheck: (candidate: string, groups: string[]) => Promise<LocalCheck>;
  log: (line: string) => Promise<void>;
  /** True only when the mail command accepted the message; a failure is retried by the caller. */
  mail: (subject: string, text: string) => Promise<boolean>;
  now: () => number;
  publication: (args: string[]) => Promise<{ code: number; out: string }>;
  pushed: () => Set<string>;
  repository: string;
}

type Env = Record<string, string | undefined>;
/** coordinate: one repair coordinator per failed batch. approve: the independent verifier-change approval. */
type AgentRole = "approve" | "coordinate";

const SHORT_SHA = 12;
const FORMATTED = /\.(?:ts|tsx|js|mjs|json|jsonc|css)$/u;
const SWIFT = /\.swift$/u;

const commandOf = (
  cmd: string[],
  cwd: string = ROOT,
  env?: Env,
  timeoutMs?: number
): ReturnType<typeof execSyncResult> =>
  execSyncResult(cmd, { cwd, env, timeout: timeoutMs });

const gitIn = (
  args: string[],
  cwd: string = ROOT,
  timeoutMs?: number,
  env?: Env
): string => {
  const res = commandOf(
    ["git", ...args],
    cwd,
    env === undefined ? undefined : { ...Bun.env, ...env },
    timeoutMs
  );
  if (res.code !== 0) {
    const detail = [res.stderr.trim(), res.stdout.trim()]
      .filter(Boolean)
      .join("\n");
    throw new Error(`git ${args.join(" ")}: ${detail}`);
  }
  return res.stdout.trim();
};

/** Candidate code never sees publisher credentials: no GitHub token, gh config, SSH agent or Git credential helper. */
const candidateEnvOf = (dir: string, groups: string[]): Env => ({
  ...Bun.env,
  ...Object.fromEntries<string | undefined>([
    ["GH_CONFIG_DIR", join(dir, ".build", "no-gh")],
    ["GH_TOKEN", undefined],
    ["GIT_ASKPASS", "/usr/bin/false"],
    ["GIT_CONFIG_PARAMETERS", "'credential.helper='"],
    ["GIT_TERMINAL_PROMPT", "0"],
    ["GITHUB_TOKEN", undefined],
    ["LIFE_PROMOTION_GROUPS", groups.join(",")],
    ["LIFE_PUSH_ATTEMPT", undefined],
    ["SSH_AUTH_SOCK", undefined],
  ]),
});

interface LocalCheck {
  isInfra?: boolean;
  isInterrupted?: boolean;
  isPassed: boolean;
  log: string;
}

const localResultOf = (
  check: ReturnType<typeof commandOf>,
  isInstallFailure = false
): LocalCheck => ({
  isInfra: isInstallFailure,
  isInterrupted:
    !isInstallFailure &&
    (check.code === INTERRUPTED_CHECK ||
      (Boolean(check.killed) && !check.stdout.trim() && !check.stderr.trim())),
  isPassed: check.code === 0,
  log: `${check.stdout}\n${check.stderr}`,
});

/** Runs the candidate's own full check, less the verified hosted groups, in a fresh detached worktree. */
const localCheckIn =
  (common: string) =>
  async (candidate: string, groups: string[]): Promise<LocalCheck> => {
    const dir = join(common, "life-promotion", "candidate");
    commandOf(["git", "worktree", "remove", "--force", dir]);
    await rm(dir, { force: true, recursive: true });
    gitIn(["worktree", "add", "--quiet", "--detach", dir, candidate]);
    const env = candidateEnvOf(dir, groups);
    try {
      const install = commandOf(
        ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
        dir,
        env
      );
      const check =
        install.code === 0
          ? commandOf(
              ["bun", "scripts/gates/check.ts", "--promotion"],
              dir,
              env
            )
          : install;
      return localResultOf(check, install.code !== 0);
    } finally {
      commandOf(["git", "worktree", "remove", "--force", dir]);
    }
  };

/** The files base..candidate changed that a formatter owns, as they exist in `dir`. */
const formattableIn = (
  dir: string,
  base: string,
  candidate: string
): { formatted: string[]; swift: string[] } => {
  const changed = gitIn(
    [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=AM",
      base,
      candidate,
    ],
    dir
  )
    .split("\n")
    .filter(Boolean);
  return {
    formatted: changed.filter((f: string): boolean => FORMATTED.test(f)),
    swift: changed.filter((f: string): boolean => SWIFT.test(f)),
  };
};

/** Runs only the formatters (never lint fixes: they change meaning), without credentials, on the changed files; returns the diff. */
const runFormatters = (
  dir: string,
  files: { formatted: string[]; swift: string[] }
): string => {
  const env = candidateEnvOf(dir, []);
  if (files.formatted.length > 0) {
    commandOf(
      ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
      dir,
      env
    );
    commandOf(["bun", "fmt", ...files.formatted], dir, env);
  }
  if (files.swift.length > 0) {
    commandOf(["swift", "format", "--in-place", ...files.swift], dir, env);
  }
  return commandOf(["git", "diff"], dir).stdout;
};

const VERIFIED_MAIN =
  /^Verified remote squash (?<sha>[0-9a-f]{40}) on origin\/main /mu;
const squashOf = (output: string): string =>
  VERIFIED_MAIN.exec(output)?.groups?.sha ?? "";

const ENV_GITHUB_TOKENS = new Set(["GH_TOKEN", "GITHUB_TOKEN"]);

/** Opens the autofix PR, or reuses the one a crashed earlier attempt left on the same branch, with this head's body. */
const openFormatterPr = (
  dir: string,
  branch: string,
  title: string,
  body: string
): string => {
  const existing = commandOf(
    [
      "gh",
      "pr",
      "list",
      "--head",
      branch,
      "--json",
      "number",
      "--jq",
      ".[0].number",
    ],
    dir
  ).stdout.trim();
  if (existing !== "") {
    return commandOf(["gh", "pr", "edit", existing, "--body", body], dir)
      .code === 0
      ? existing
      : "";
  }
  const pr = commandOf(
    [
      "gh",
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      title,
      "--body",
      body,
    ],
    dir
  );
  return pr.code === 0 ? (pr.stdout.trim().split("/").at(-1) ?? "") : "";
};

/**
 * Lands a deterministic fix through main's review door: the formatter's own diff, labelled as such. The door runs from
 * this checkout's own code against the autofix worktree, which has the PR branch checked out at its head. A branch or
 * PR left by a crashed attempt is reused, never a reason to stop.
 */
const landFormatterDiff = (dir: string, candidate: string): string => {
  const short = candidate.slice(0, SHORT_SHA);
  const branch = `autofix/${short}`;
  gitIn(["switch", "--quiet", "--force-create", branch], dir);
  gitIn(
    [
      "commit",
      "--quiet",
      "--all",
      "--message",
      `Apply formatters to the files ${short} changed`,
    ],
    dir
  );
  gitIn(
    ["push", "--quiet", "--force", "origin", `HEAD:refs/heads/${branch}`],
    dir
  );
  const head = gitIn(["rev-parse", "HEAD"], dir);
  const body = [
    `The promoter's deterministic autofix for main snapshot ${candidate}: \`bun fmt\` and \`swift format\` on the files it changed. No model wrote this.`,
    "",
    "## Focused review",
    `Reviewed head: ${head}`,
    "Result: clear",
    "Reviewer: the formatters themselves (deterministic, no model)",
    "Proof: the diff is exactly the formatters' output on the changed files; the promoter's next combined recheck verifies the result in full.",
  ].join("\n");
  const number = openFormatterPr(
    dir,
    branch,
    `Format the files ${short} changed`,
    body
  );
  if (number === "") {
    return "";
  }
  // As tools/merge-pr.sh does: gh's own login, never a token from the environment.
  const merged = commandOf(
    ["python3", join(ROOT, "scripts/doors/publication.py"), "merge", number],
    dir,
    Object.fromEntries(
      Object.entries(Bun.env).filter(
        ([name]: [string, string | undefined]): boolean =>
          !ENV_GITHUB_TOKENS.has(name)
      )
    )
  );
  // Publication squashes the PR. Its topic head never lands on main.
  return merged.code === 0 ? squashOf(merged.stdout) : "";
};

/**
 * The deterministic autofix, before any model: formatters on the files base..candidate changed, at main's current tip.
 * A diff lands through main's door; returns the landed head ("" when nothing landed) and the patch for the evidence.
 */
const autofixIn =
  (common: string) =>
  async (
    base: string,
    candidate: string
  ): Promise<{ landed: string; patch: string }> => {
    const dir = join(common, "life-promotion", "autofix");
    let patch = "";
    try {
      commandOf(["git", "worktree", "remove", "--force", dir]);
      await rm(dir, { force: true, recursive: true });
      gitIn([
        "fetch",
        "--quiet",
        "origin",
        "+refs/heads/main:refs/remotes/origin/main",
      ]);
      gitIn([
        "worktree",
        "add",
        "--quiet",
        "--detach",
        dir,
        "refs/remotes/origin/main",
      ]);
      patch = runFormatters(dir, formattableIn(dir, base, candidate));
      return {
        landed: patch === "" ? "" : landFormatterDiff(dir, candidate),
        patch,
      };
    } catch (error: unknown) {
      // An autofix that cannot set up or land is no stop: the failure goes on to repair, with any patch as evidence.
      process.stderr.write(`autofix did not land: ${String(error)}\n`);
      return { landed: "", patch };
    } finally {
      commandOf(["git", "worktree", "remove", "--force", dir]);
    }
  };

const promotionLogPathOf = (common: string): string =>
  join(common, "life-promotion.log");

const loggerOf =
  (common: string) =>
  async (line: string): Promise<void> => {
    const stamped = `${clock().toISOString()} ${line}`;
    await appendFile(promotionLogPathOf(common), `${stamped}\n`);
    process.stdout.write(`${stamped}\n`);
  };

const agentOf =
  (log: (line: string) => Promise<void>) =>
  async (brief: string, title: string, role: AgentRole): Promise<string> => {
    const command = Bun.env.LIFE_PROMOTION_AGENT;
    if (command === undefined || command === "") {
      await log(`no agent launcher configured for ${role}: ${title}`);
      throw new Error("no agent launcher configured");
    }
    const res = execSyncResult(
      // The configured command plus explicit title and role arguments (a bare path would otherwise receive none).
      ["sh", "-c", `${command} "$@"`, "promotion-agent", title, role],
      { cwd: ROOT, stdin: brief }
    );
    if (res.code !== 0) {
      throw new Error(`launcher exited ${res.code}: ${res.stderr.trim()}`);
    }
    return res.stdout.trim() || "started";
  };

const mailOf =
  (log: (line: string) => Promise<void>) =>
  async (subject: string, text: string): Promise<boolean> => {
    const res = commandOf([
      "sh",
      "-c",
      'tools/promote.sh mail "$1" "$2"',
      "mail",
      subject,
      text,
    ]);
    if (res.code !== 0) {
      await log(`mail failed: ${subject}`);
    }
    return res.code === 0;
  };

const readRepositoryName = (): string =>
  Bun.env.LIFE_PROMOTION_REPOSITORY ??
  commandOf([
    "gh",
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "-q",
    ".nameWithOwner",
  ]).stdout.trim();

/** The Git common directory of the checkout this file runs in: the promoter's state and evidence live there. */
const readCommonDir = (): string =>
  gitIn(["rev-parse", "--path-format=absolute", "--git-common-dir"]);

/** Real IO from the trusted checkout this file runs in. */
const realIo = (): Io => {
  const common = readCommonDir();
  const log = loggerOf(common);
  return {
    agent: agentOf(log),
    autofix: autofixIn(common),
    common,
    gh: (args: string[], timeoutMs?: number) =>
      commandOf(["gh", ...args], ROOT, undefined, timeoutMs),
    git: gitIn,
    gitOk: (args: string[]): boolean => commandOf(["git", ...args]).code === 0,
    hasSwiftMac: (Bun.env.LIFE_PROMOTION_SWIFT ?? "") !== "",
    localCheck: localCheckIn(common),
    log,
    mail: mailOf(log),
    now: (): number => clock().getTime(),
    publication: (args: string[]): Promise<{ code: number; out: string }> => {
      const res = commandOf([
        "python3",
        join(ROOT, "scripts/doors/publication.py"),
        ...args,
      ]);
      return Promise.resolve({
        code: res.code,
        out: `${res.stdout}${res.stderr}`,
      });
    },
    pushed: (): Set<string> => readPushed(ROOT),
    repository: readRepositoryName(),
  };
};

export type { AgentRole, Io };
export {
  candidateEnvOf,
  commandOf,
  localResultOf,
  loggerOf,
  promotionLogPathOf,
  readCommonDir,
  realIo,
  squashOf,
};
