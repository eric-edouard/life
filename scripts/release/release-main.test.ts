import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// tools/release-main.sh's tick, hermetic: PATH is the stub folder then /usr/bin:/bin, so the real fly, gh, pmset,
// memory_pressure, resend and bun never run; HOME, the checkout (a clone of a bare origin) and the state folder are
// under this run's $TMPDIR (asserted before it runs).
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const OLD = "2001-01-01T00:00:00Z";

function release({ diverged }: { diverged: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "release-main-"));
  dirs.push(root);
  const [stubs, origin, repo, state] = [
    "stubs",
    "origin.git",
    "repo",
    "state",
  ].map((d) => String(join(root, d)));
  mkdirSync(String(stubs));
  mkdirSync(String(state));
  const calls = join(root, "calls");
  const stub = (name: string, body: string) => {
    writeFileSync(
      join(String(stubs), name),
      `#!/bin/sh\necho "${name} $*" >>'${calls}'\n${body}\n`
    );
    chmodSync(join(String(stubs), name), 0o755);
  };
  stub("fly", "exit 0");
  stub("pmset", "echo \"Now drawing from 'AC Power'\"");
  stub("memory_pressure", 'echo "System-wide memory free percentage: 90%"');
  for (const name of ["gh", "resend", "bun", "claude", "pgrep"]) {
    stub(name, "exit 1");
  }
  const env = {
    GIT_AUTHOR_DATE: OLD,
    GIT_COMMITTER_DATE: OLD,
    HOME: root,
    LIFE_RELEASE_REPO: String(repo),
    LIFE_RELEASE_STATE: String(state),
    PATH: `${stubs}:/usr/bin:/bin`,
  };
  for (const path of [
    env.HOME,
    env.LIFE_RELEASE_REPO,
    env.LIFE_RELEASE_STATE,
    String(stubs),
  ]) {
    expect(path.startsWith(tmpdir())).toBe(true);
  }
  expect(env.PATH).toBe(`${stubs}:/usr/bin:/bin`);
  const git = (cwd: string, ...args: string[]) =>
    Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.invalid",
        ...args,
      ],
      { cwd, env }
    )
      .stdout.toString()
      .trim();
  git(root, "init", "-q", "--bare", "-b", "main", String(origin));
  git(root, "clone", "-q", String(origin), String(repo));
  writeFileSync(join(String(repo), "a.txt"), "a");
  git(String(repo), "add", ".");
  git(String(repo), "commit", "-qm", "first");
  git(String(repo), "push", "-q", "origin", "HEAD:main");
  const first = git(String(repo), "rev-parse", "HEAD");
  for (const target of ["mac", "phone", "relay", "web"]) {
    writeFileSync(join(String(state), `${target}.released`), `${first}\n`);
  }
  // main moves: a push relay image change (the relay alone, not the Mac app).
  mkdirSync(join(String(repo), "apps/push-relay"), { recursive: true });
  writeFileSync(join(String(repo), "apps/push-relay/Dockerfile"), "FROM x");
  git(String(repo), "add", ".");
  git(String(repo), "commit", "-qm", "relay");
  git(String(repo), "push", "-q", "origin", "HEAD:main");
  const head = git(String(repo), "rev-parse", "HEAD");
  git(String(repo), "reset", "-q", "--hard", first);
  if (diverged) {
    writeFileSync(join(String(repo), "local.txt"), "local");
    git(String(repo), "add", ".");
    git(String(repo), "commit", "-qm", "local only");
  }
  const run = Bun.spawnSync(
    ["/bin/zsh", join(LIFE_CODE_DIR, "tools/release-main.sh"), "tick"],
    { env }
  );
  const read = (file: string) =>
    existsSync(join(String(state), file))
      ? readFileSync(join(String(state), file), "utf8").trim()
      : "";
  return {
    code: run.exitCode,
    deployed:
      existsSync(calls) && readFileSync(calls, "utf8").includes("fly deploy"),
    head,
    read,
  };
}

test("release-main-refuses-non-ff: a checkout that does not fast-forward to main releases nothing and exits 1", () => {
  // regression case: release-main-refuses-non-ff
  const result = release({ diverged: true });
  expect(result.code).toBe(1);
  expect(result.deployed).toBe(false);
  expect(result.read("ff.failed")).toBe(result.head);
  expect(result.read("release.log")).toContain("does not fast-forward to main");
});

test("release-main: a touched target is released and its sha written", () => {
  const result = release({ diverged: false });
  expect(result.code).toBe(0);
  expect(result.deployed).toBe(true);
  expect(result.read("relay.released")).toBe(result.head);
});
