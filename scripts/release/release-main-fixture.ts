import { afterAll, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { exec } from "@life/server/src/core/proc";

// tools/release-main.sh's tick, hermetic: PATH is the stub folder then /usr/bin:/bin, so the real fly, gh, pmset,
// memory_pressure, resend and bun never run; HOME, the checkout (a clone of a bare origin) and the state folder are
// under this run's $TMPDIR (asserted before it runs).
const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true }))
  );
});

const OLD = "2001-01-01T00:00:00Z";
const EXECUTABLE = 0o755;
/** Over 64 KiB of file names: more than a pipe holds once its reader has gone. */
const BIG_DIFF_FILES = 2000;

/** Writes each state file that has a value, one line each. */
const writeStateFiles = async (
  state: string,
  files: [string, number | string | undefined][]
): Promise<void> => {
  await Promise.all(
    files.map(([name, value]) =>
      value === undefined
        ? Promise.resolve()
        : writeFile(join(state, name), `${value}\n`)
    )
  );
};

interface ReleaseFaultOptions {
  checksFail?: boolean;
  deployFails?: boolean;
  /** `bun install --frozen-lockfile --ignore-scripts` fails before the release checks run. */
  installFails?: boolean;
  /** The landing also touches the Mac app, whose build fails with BUILD_BAD after writing build.log. */
  macBuildBad?: boolean;
  /** The landing also touches the Mac app, whose swap finds an open agent turn. */
  macBusy?: boolean;
  /** The Mac build runs out of time, having written these lines to its log. */
  macTimesOut?: string[];
  /** The landing also touches the Mac app, whose build and swap end with this line. */
  macEnds?:
    | "SWAP_OK"
    | "SWAP_HELD"
    | "SWAP_PARKED"
    | "NIGHT_BUSY"
    | "SWAP_ROLLBACK_OK previous 0.0.1";
  /** Shell lines standing in for a whole step of the Mac's update feed (`mac-feed.ts`). */
  macFeed?: string;
  /** Whether this Mac is parked for migration (`move-parked.json`). */
  macParked?: boolean;
  /** Tailscale drops during the phone build, so neither it nor the restored one can be checked. */
  phoneCutOff?: "previous restored" | "no previous";
  /** The phone build itself fails. */
  phoneFails?: boolean;
  /** Shell lines standing in for the whole phone build. */
  phoneBuild?: string;
  /** The new push relay never answers its health probe; the restored one does. */
  probeFails?: boolean;
  /** The new push relay's machine is still asleep for this many health probes. */
  probesAsleep?: number;
  recoveryFails?: boolean;
}

interface ReleaseTimingOptions {
  /** When work first became due (epoch seconds), else none recorded. */
  dueSince?: number;
  /** When open agent turns last held the Mac swap (epoch seconds), else never. */
  macBusyAt?: number;
  /** The landing also touches the phone, whose last build was at this time (epoch seconds). */
  phoneAt?: number;
  /** When a repair builder was last started for the relay (epoch seconds), else never. */
  repairAt?: number;
  /** When main was first seen at its head (epoch seconds; 1 = long ago). */
  seenAt?: number;
}

interface ReleaseOptions extends ReleaseFaultOptions, ReleaseTimingOptions {
  /** Prepares the state folder just before the first tick. */
  before?: (at: { first: string; head: string; state: string }) => unknown;
  /** launchd answers that both lanes' agents are loaded. */
  agentsLoaded?: boolean;
  /** The lane that ticks, else the computer's. */
  lane?: "phone" | "tests";
  /** A command line `pgrep` finds running, matched against the script's own pattern. */
  running?: string;
  /** The landing also adds enough unrelated files that git's diff outlives a pipe reader stopping at its first match. */
  bigDiff?: boolean;
  diverged: boolean;
  /** A repair builder launcher is installed (a stub that records its title, role and brief). */
  hasRepairAgent?: boolean;
  /** The landing also changes the web relay, released after the push relay in the same pass. */
  hasWebToo?: boolean;
  /** The kill switch's reason, when releases are held. */
  held?: string;
  priorRollbacks?: number;
  /** What Tailscale says of this Mac, else no answer. */
  tailscaleOnline?: boolean;
  /** What the model writes as the phone build's notes, else nothing (the PR titles are used). */
  whatsNew?: string;
}

async function installReleaseStubs(
  root: string,
  stubs: string,
  calls: string,
  opts: Pick<
    ReleaseOptions,
    | "agentsLoaded"
    | "checksFail"
    | "hasRepairAgent"
    | "installFails"
    | "macFeed"
    | "phoneBuild"
    | "phoneCutOff"
    | "phoneFails"
    | "probeFails"
    | "probesAsleep"
    | "running"
    | "tailscaleOnline"
    | "whatsNew"
  >
) {
  const stub = async (name: string, body: string): Promise<void> => {
    await writeFile(
      join(stubs, name),
      `#!/bin/sh\necho "${name} $*" >>'${calls}'\n${body}\n`
    );
    await chmod(join(stubs, name), EXECUTABLE);
  };
  await stub(
    "date",
    `[ "$*" = "+%s" ] && { echo ${FIXTURE_NOW}; exit 0; }; exec /bin/date "$@"`
  );
  await stub("security", "exit 0");
  await stub("pmset", "echo \"Now drawing from 'AC Power'\"");
  await stub(
    "memory_pressure",
    'echo "System-wide memory free percentage: 90%"'
  );
  await Promise.all(["gh", "claude"].map((name) => stub(name, "exit 1")));
  await stub("resend", `echo "mail key: $RESEND_API_KEY" >>'${calls}'; exit 1`);
  // Never the real one: it would start a release job here.
  await stub(
    "launchctl",
    opts.agentsLoaded === true ? "exit 0" : '[ "$1" != print ]'
  );
  await stub("sleep", "exit 0");
  await stub("pgrep", `printf '%s\\n' '${opts.running ?? ""}' | grep -qE "$2"`);
  await stub(
    "tailscale",
    opts.tailscaleOnline === undefined
      ? "exit 1"
      : `[ -f '${root}/cut-off' ] && { echo '{"Self":{"Online":false}}'; exit 0; }; echo '{"Self":{"Online":${opts.tailscaleOnline}}}'`
  );
  if (opts.whatsNew !== undefined) {
    await stub("claude", `printf '%s\\n' '${opts.whatsNew}'`);
  }
  const cutOff = `touch '${root}/cut-off'; echo "error: OTA_RECOVERY_FAILED: previous download could not be restored and verified" >&2; echo "error: ${opts.phoneCutOff === "no previous" ? "no previous download" : "/usr/bin/curl -q: curl: (28) Failed to connect"}" >&2; exit 1; `;
  // The phone build refuses a dash-led value after a bare --notes, as node:util's parseArgs does.
  await stub(
    "bun",
    `[ -z "$FLY_API_TOKEN" ] || exit 79
case "$*" in
  *--mask*) cat ;;
  *install:phone*) ${opts.phoneBuild ?? ""}
    ${opts.phoneCutOff === undefined ? "" : cutOff}${opts.phoneFails === true ? "echo broken >&2; exit 1; " : ""}[ -n "$USER" ] || { echo "Couldn't find current username" >&2; exit 1; }; prev=""; for a in "$@"; do if [ "$prev" = --notes ]; then case "$a" in -*) echo "Option '--notes' argument is ambiguous." >&2; exit 1 ;; esac; fi; prev=$a; done
    echo "Life 20261216.1200 (abc1234, 1.0 MB)"; echo "Install page: https://phone.example.invalid/" ;;
  *install*--frozen-lockfile*) exit ${opts.installFails === true ? 1 : 0} ;;
  *mac-feed.ts*) ${opts.macFeed ?? ""} ;;
  *release-check*) exit ${opts.checksFail === true ? 1 : 0} ;;
  *) exit ${opts.checksFail === true ? 1 : 0} ;;
esac`
  );
  await stub(
    "curl",
    opts.probeFails === true
      ? `grep -q -- --rollback '${calls}'`
      : `[ "$(grep -c '^curl ' '${calls}')" -gt ${opts.probesAsleep ?? 0} ]`
  );
  const launcher = join(root, "repair-agent");
  if (opts.hasRepairAgent === true) {
    await writeFile(
      launcher,
      `#!/bin/sh\n{ echo "repair-agent $1 | $2"; cat; } >>'${calls}'\necho thread-1\n`
    );
    await chmod(launcher, EXECUTABLE);
  }
  return { launcher, stub };
}

async function seedReleaseCommit(
  repo: string,
  opts: Pick<
    ReleaseOptions,
    | "bigDiff"
    | "hasWebToo"
    | "macBuildBad"
    | "macBusy"
    | "macEnds"
    | "macTimesOut"
    | "phoneAt"
  >
) {
  // main moves: a push relay image change (the relay alone, not the Mac app).
  await mkdir(join(repo, "apps/push-relay"), { recursive: true });
  await writeFile(join(repo, "apps/push-relay/Dockerfile"), "FROM x");
  if (opts.hasWebToo === true) {
    await mkdir(join(repo, "apps/web-relay"), { recursive: true });
    await writeFile(join(repo, "apps/web-relay/Dockerfile"), "FROM x");
  }
  if (opts.bigDiff === true) {
    const many = join(repo, "zz-unrelated-files-after-the-relay-in-diff-order");
    await mkdir(many);
    await Promise.all(
      Array.from({ length: BIG_DIFF_FILES }, (_, i) =>
        writeFile(join(many, `file-${i}`), String(i))
      )
    );
  }
  if (opts.phoneAt !== undefined) {
    await mkdir(join(repo, "apps/ios"), { recursive: true });
    await writeFile(join(repo, "apps/ios/x.swift"), "x");
  }
  if (
    opts.macBusy === true ||
    opts.macBuildBad === true ||
    opts.macEnds !== undefined ||
    opts.macTimesOut !== undefined
  ) {
    await writeFile(join(repo, ".env"), "LIFE_SIGN_IDENTITY=fake\n");
    const swap = join(repo, "tools/build-and-swap.sh");
    const endsInTime = `echo "build-and-swap $*" >>"$HOME/calls"; echo ${opts.macEnds ?? "DRAIN_BUSY"}; exit ${opts.macEnds === "SWAP_OK" ? 0 : 1}\n`;
    const timesOut = `mkdir -p "$HOME/tools-state"; printf '%s\\n' ${(opts.macTimesOut ?? []).map((line) => `'${line}'`).join(" ")} >"$HOME/tools-state/build.log"; exit 124\n`;
    const runs = opts.macTimesOut === undefined ? endsInTime : timesOut;
    await writeFile(
      swap,
      opts.macBuildBad === true
        ? 'mkdir -p "$HOME/tools-state"; { echo "Error: made-up mac compile failure"; seq 1 40; } >"$HOME/tools-state/build.log"; echo BUILD_BAD; exit 1\n'
        : runs
    );
    await mkdir(join(repo, "apps/server"), { recursive: true });
    await writeFile(join(repo, "apps/server/x.ts"), "x");
  }
}

export async function release({
  agentsLoaded,
  before,
  diverged,
  lane,
  macEnds,
  macParked = false,
  running,
  deployFails = false,
  probeFails = false,
  probesAsleep,
  recoveryFails = false,
  priorRollbacks = 0,
  checksFail = false,
  installFails = false,
  macBuildBad = false,
  macBusy = false,
  macTimesOut,
  phoneBuild,
  phoneCutOff,
  phoneFails = false,
  seenAt = 1,
  dueSince,
  macBusyAt,
  phoneAt,
  bigDiff = false,
  tailscaleOnline,
  whatsNew,
  held,
  repairAt,
  hasRepairAgent = false,
  hasWebToo = false,
  macFeed,
}: ReleaseOptions) {
  const root = await mkdtemp(join(tmpdir(), "release-main-"));
  dirs.push(root);
  const [stubs = "", origin = "", repo = "", state = ""] = [
    "stubs",
    "origin.git",
    "repo",
    "state",
  ].map((d) => join(root, d));
  await mkdir(stubs);
  await mkdir(state);
  await writeStateFiles(state, [
    ["mail-to", "owner@example.invalid"],
    ["relay.rollbacks", priorRollbacks],
    ["phone.at", phoneAt],
    ["mac.busy-at", macBusyAt],
    ["hold", held],
    ["relay.repair-at", repairAt],
    ["due.since", dueSince],
  ]);
  const calls = join(root, "calls");
  // The owner's shell: its keys come from 1Password, once per process tree, and each load is counted here.
  await writeFile(
    join(root, ".zshrc"),
    `if [ -z "$AGENT_KEYS_LOADED" ]; then
  echo "keys loaded" >>'${calls}'
  export FLY_API_TOKEN=fake-fly-token RESEND_PERSONAL_API_KEY=fake-mail-key AGENT_KEYS_LOADED=1
fi
`
  );
  const { launcher, stub } = await installReleaseStubs(root, stubs, calls, {
    agentsLoaded,
    checksFail,
    hasRepairAgent,
    installFails,
    macFeed,
    phoneBuild,
    phoneCutOff,
    phoneFails,
    probeFails,
    probesAsleep,
    running,
    tailscaleOnline,
    whatsNew,
  });
  const env = {
    ...Object.fromEntries([
      ["LIFE_RELEASE_AGENT", hasRepairAgent ? launcher : ""],
      ["UNRELATED_CANARY", "must-not-reach-release-child"],
      ["USER", "fixture-user"],
      ["LOGNAME", "fixture-user"],
    ]),
    GIT_AUTHOR_DATE: OLD,
    GIT_COMMITTER_DATE: OLD,
    HOME: root,
    // A run cut off mid-install loses its stubs and falls through to /bin/launchctl, which then replaced the owner's job.
    LIFE_RELEASE_LABEL: FIXTURE_LABEL,
    LIFE_RELEASE_REPO: repo,
    LIFE_RELEASE_STATE: state,
    LIFE_TOOLS_STATE: join(root, "tools-state"),
    PATH: `${stubs}:/usr/bin:/bin`,
  };
  for (const path of [
    env.HOME,
    env.LIFE_RELEASE_REPO,
    env.LIFE_RELEASE_STATE,
    stubs,
  ]) {
    expect(path.startsWith(tmpdir())).toBe(true);
  }
  expect(env.PATH).toBe(`${stubs}:/usr/bin:/bin`);
  const git = async (cwd: string, ...args: string[]): Promise<string> => {
    const proc = Bun.spawn(
      [
        "git",
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.invalid",
        ...args,
      ],
      { cwd, env, stdout: "pipe", stderr: "ignore" }
    );
    const output = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) {
      throw new Error(`fixture git failed: ${args[0]}`);
    }
    return output.trim();
  };
  await git(root, "init", "-q", "--bare", "-b", "main", origin);
  await git(root, "clone", "-q", origin, repo);
  await mkdir(join(repo, "apps/push-relay"), { recursive: true });
  await writeFile(
    join(repo, "apps/push-relay/fly.toml"),
    'app = "life-push"\n# previous config\n'
  );
  await mkdir(join(repo, "tools"), { recursive: true });
  await copyFile(
    join(LIFE_CODE_DIR, "tools/relay-rollback.sh"),
    join(repo, "tools/relay-rollback.sh")
  );
  await writeFile(join(repo, "a.txt"), "a");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "first");
  await git(repo, "push", "-q", "origin", "HEAD:main");
  if (macFeed !== undefined) {
    await git(repo, "push", "-q", "origin", "HEAD:production");
    // As on the live Mac: GitHub alone makes the version's tag, and the checkout's plain fetch leaves tags out.
    await git(repo, "config", "remote.origin.tagOpt", "--no-tags");
    await git(origin, "tag", "v1.6.1", "production");
    // A release being cut here: its own tag differs from origin's, and another is not pushed yet.
    await git(origin, "tag", "v1.5.0", "production");
    await git(repo, "tag", "v1.5.0", "HEAD^{tree}");
    await git(repo, "tag", "v1.7.0", "HEAD^{tree}");
    await git(repo, "config", "fetch.prune", "true");
  }
  await git(repo, "checkout", "-q", "-B", "main", "--track", "origin/main");
  const first = await git(repo, "rev-parse", "HEAD");
  await stub(
    "fly",
    `[ -z "$UNRELATED_CANARY" ] || exit 77
[ "$FLY_API_TOKEN" = fake-fly-token ] || exit 78
case "$*" in releases*) echo '[{"Status":"complete","ImageRef":"registry.fly.io/life-push:${first}"}]' ;; *--rollback*) exit ${recoveryFails ? 1 : 0} ;; *) ${deployFails ? "echo 'Error: made-up early cause' >&2; seq 1 40; exit 1" : "exit 0"} ;; esac`
  );
  const jq = Bun.which("jq");
  const timeout = Bun.which("timeout");
  if (!(jq !== null && jq !== "" && timeout !== null && timeout !== "")) {
    throw new Error("release fixtures need jq and timeout");
  }
  await Promise.all([
    symlink(jq, join(stubs, "jq")),
    symlink(timeout, join(stubs, "timeout")),
  ]);

  await Promise.all(
    ["mac", "phone", "relay", "web"].map((target) =>
      writeFile(join(state, `${target}.released`), `${first}\n`)
    )
  );
  await seedReleaseCommit(repo, {
    bigDiff,
    hasWebToo,
    macTimesOut,
    macBuildBad,
    macBusy,
    macEnds,
    phoneAt,
  });
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "relay");
  await git(repo, "push", "-q", "origin", "HEAD:main");
  const head = await git(repo, "rev-parse", "HEAD");
  // Main was seen at this head long ago: the quiet period is over.
  await writeFile(join(state, "main.seen"), `${head} ${seenAt}\n`);
  await git(repo, "reset", "-q", "--hard", first);
  if (diverged) {
    await writeFile(join(repo, "local.txt"), "local");
    await git(repo, "add", ".");
    await git(repo, "commit", "-qm", "local only");
  }
  if (macParked) {
    const machineDir = join(root, "Library/Application Support/Life");
    await mkdir(machineDir, { recursive: true });
    await writeFile(
      join(machineDir, "move-parked.json"),
      JSON.stringify({ version: 1 })
    );
  }
  await before?.({ first, head, state });
  const run = (...args: string[]) =>
    exec(["/bin/zsh", join(LIFE_CODE_DIR, "tools/release-main.sh"), ...args], {
      env,
    });
  const { code, stdout, stderr } = await run(
    "tick",
    ...(lane === undefined ? [] : [lane])
  );
  const read = (file: string) =>
    existsSync(join(state, file))
      ? readFileSync(join(state, file), "utf8").trim()
      : "";
  return {
    code,
    deployed:
      existsSync(calls) && readFileSync(calls, "utf8").includes("fly deploy"),
    head,
    /** Another landing on main, of one file; the checkout stays behind. */
    land: async (file: string) => {
      const at = await git(repo, "rev-parse", "HEAD");
      await git(repo, "reset", "-q", "--hard", "origin/main");
      await writeFile(join(repo, file), "landed");
      await git(repo, "add", ".");
      await git(repo, "commit", "-qm", `lands ${file}`);
      await git(repo, "push", "-q", "origin", "HEAD:main");
      await git(repo, "reset", "-q", "--hard", at);
    },
    output: stdout + stderr,
    calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
    /** Every call so far, the later runs' included. */
    callsNow: () => readFileSync(calls, "utf8"),
    read,
    /** Runs the script again on the same machine: another tick, or a command. */
    run,
    state,
  };
}

/** The tick's own clock: `date +%s` answers this instant (epoch seconds), so tests never wait on real time. */
export const FIXTURE_NOW = 1_797_000_000;

/** The tests' own LaunchAgent label, never the owner's. */
export const FIXTURE_LABEL = "invalid.example.release-test";
