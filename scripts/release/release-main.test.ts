import { afterAll, describe, expect, test as it } from "bun:test";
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

async function release({
  diverged,
  deployFails = false,
  probeFails = false,
  recoveryFails = false,
  priorRollbacks = 0,
  checksFail = false,
}: {
  diverged: boolean;
  deployFails?: boolean;
  probeFails?: boolean;
  recoveryFails?: boolean;
  priorRollbacks?: number;
  checksFail?: boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "release-main-"));
  dirs.push(root);
  const [stubs = "", origin = "", repo = "", state = ""] = [
    "stubs",
    "origin.git",
    "repo",
    "state",
  ].map((d) => String(join(root, d)));
  await mkdir(stubs);
  await mkdir(state);
  await writeFile(join(state, "mail-to"), "owner@example.invalid");
  await writeFile(join(state, "relay.rollbacks"), String(priorRollbacks));
  const calls = join(root, "calls");
  const stub = async (name: string, body: string): Promise<void> => {
    await writeFile(
      join(stubs, name),
      `#!/bin/sh\necho "${name} $*" >>'${calls}'\n${body}\n`
    );
    await chmod(join(stubs, name), 0o755);
  };

  await stub("pmset", "echo \"Now drawing from 'AC Power'\"");
  await stub(
    "memory_pressure",
    'echo "System-wide memory free percentage: 90%"'
  );
  await Promise.all(
    ["gh", "resend", "claude", "pgrep"].map((name) => stub(name, "exit 1"))
  );
  await stub(
    "bun",
    `[ -z "$FLY_API_TOKEN" ] || exit 79
case "$*" in *--mask*) cat ;; *) exit ${checksFail ? 1 : 0} ;; esac`
  );
  await stub(
    "curl",
    probeFails
      ? `[ -f '${root}/probed' ] && exit 0; touch '${root}/probed'; exit 1`
      : "exit 0"
  );
  const env = {
    ...Object.fromEntries([
      ["UNRELATED_CANARY", "must-not-reach-release-child"],
      ["FLY_API_TOKEN", "fake-fly-token"],
    ]),
    GIT_AUTHOR_DATE: OLD,
    GIT_COMMITTER_DATE: OLD,
    HOME: root,
    LIFE_RELEASE_REPO: repo,
    LIFE_RELEASE_STATE: state,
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
  const first = await git(repo, "rev-parse", "HEAD");
  await stub(
    "fly",
    `[ -z "$UNRELATED_CANARY" ] || exit 77
[ "$FLY_API_TOKEN" = fake-fly-token ] || exit 78
case "$*" in releases*) echo '[{"Status":"complete","ImageRef":"registry.fly.io/life-push:${first}"}]' ;; *--rollback*) exit ${recoveryFails ? 1 : 0} ;; *) exit ${deployFails ? 1 : 0} ;; esac`
  );
  const jq = Bun.which("jq");
  const timeout = Bun.which("timeout");
  if (!(jq && timeout)) {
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
  // main moves: a push relay image change (the relay alone, not the Mac app).
  await mkdir(join(repo, "apps/push-relay"), { recursive: true });
  await writeFile(join(repo, "apps/push-relay/Dockerfile"), "FROM x");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "relay");
  await git(repo, "push", "-q", "origin", "HEAD:main");
  const head = await git(repo, "rev-parse", "HEAD");
  await git(repo, "reset", "-q", "--hard", first);
  if (diverged) {
    await writeFile(join(repo, "local.txt"), "local");
    await git(repo, "add", ".");
    await git(repo, "commit", "-qm", "local only");
  }
  const run = Bun.spawn(
    ["/bin/zsh", join(LIFE_CODE_DIR, "tools/release-main.sh"), "tick"],
    { env, stdout: "pipe", stderr: "pipe" }
  );
  const [code, stdout, stderr] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  const read = (file: string) =>
    existsSync(join(state, file))
      ? readFileSync(join(state, file), "utf8").trim()
      : "";
  return {
    code,
    deployed:
      existsSync(calls) && readFileSync(calls, "utf8").includes("fly deploy"),
    head,
    output: stdout + stderr,
    calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
    read,
  };
}

describe("release-main 1", () => {
  it.concurrent("release-main-refuses-non-ff: a checkout that does not fast-forward to main releases nothing and exits 1", async () => {
    // regression case: release-main-refuses-non-ff
    const result = await release({ diverged: true });
    expect(result.code).toBe(1);
    expect(result.deployed).toBe(false);
    expect(result.read("ff.failed")).toBe(result.head);
    expect(result.read("release.log")).toContain(
      "does not fast-forward to main"
    );
  });
});

describe("release-main 2", () => {
  it.concurrent("release-main: a touched target is released and its sha written", async () => {
    const result = await release({ diverged: false, priorRollbacks: 1 });
    expect(result.code).toBe(0);
    expect(result.deployed).toBe(true);
    expect(result.read("relay.released")).toBe(result.head);
    expect(result.read("relay.rollbacks")).toBe("");
    expect(result.calls).not.toContain("fake-fly-token");
  });
});

describe("release-main 3", () => {
  it.concurrent("release-rollback-on-failed-probe: a failed deploy restores its captured image/config and does not advance released", async () => {
    const result = await release({ diverged: false, deployFails: true });
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.calls).toContain(
      "--rollback --image registry.fly.io/life-push:"
    );
    expect(result.read("relay.rollbacks")).toBe("1");
    expect(result.read("relay.failed")).toBe(result.head);
  });
});

describe("release-main 4", () => {
  it.concurrent("release-rollback-on-failed-probe: a failed health probe or failed recovery never marks the candidate released", async () => {
    const result = await release({
      diverged: false,
      probeFails: true,
      recoveryFails: true,
    });
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.calls).toContain("--rollback");
    expect(result.read("release.log")).toContain("recovery failed");
  });
});

describe("release-main 5", () => {
  it.concurrent("release-repeated-rollback-alert-once: the second verified recovery replaces its ordinary failure mail", async () => {
    const result = await release({
      diverged: false,
      deployFails: true,
      priorRollbacks: 1,
    });
    expect(result.read("relay.rollbacks")).toBe("2");
    expect(result.read("relay.rollback-alert")).toBe(result.head);
    const mails = result.calls
      .split("\n")
      .filter((line) => line.startsWith("resend emails send"));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain("Life updates rolled back twice: push relay");
  });
});

describe("release-main 6", () => {
  it.concurrent("release-exact-sha-e2e-required: a failing headless check blocks every deploy", async () => {
    const result = await release({ diverged: false, checksFail: true });
    expect(result.deployed).toBe(false);
    expect(result.read("waiting")).toContain("release checks failed");
  });
});

describe("release-main 7", () => {
  it.concurrent("release-rollback-on-failed-probe: recovery verifies after a new image's health probe fails", async () => {
    const result = await release({ diverged: false, probeFails: true });
    expect(result.read("relay.rollbacks")).toBe("1");
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.read("release.log")).toContain("restored and verified");
  });
});
