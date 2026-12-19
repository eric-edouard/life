import { expect, test as it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// tools/relay-rollback.sh against a made-up relay folder in its own git repo and a fake `fly`: the previous release's
// image comes back with its own commit's fly.toml, and nothing is deployed when there is no earlier release to restore.

const SCRIPT = join(LIFE_CODE_DIR, "tools/relay-rollback.sh");

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_AUTHOR_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
    },
  })
    .stdout.toString()
    .trim();

/** A repo with two commits of `apps/web-relay/fly.toml`, a fake `fly`, and a run of the script against `releases`. */
function rollbackOf(releases: (shas: string[]) => object[]) {
  const dir = mkdtempSync(join(tmpdir(), "relay-rollback-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "apps/web-relay"), { recursive: true });
  git(repo, "init", "-q");
  const shas = ["older", "newer"].map((label) => {
    writeFileSync(
      join(repo, "apps/web-relay/fly.toml"),
      `app = "hostedbyme"\n# ${label}\nproxy_proto = ${label === "older" ? "false" : "true"}\n`
    );
    git(repo, "add", ".");
    git(repo, "commit", "-qm", label);
    return git(repo, "rev-parse", "HEAD");
  });
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "releases.json"), JSON.stringify(releases(shas)));
  writeFileSync(
    join(bin, "fly"),
    `#!/bin/sh\nif [ "$1" = releases ]; then cat "${dir}/releases.json"; exit 0; fi\nfor a in "$@"; do printf '%s\\n' "$a"; done >"${dir}/deployed"\nprev=""; for a in "$@"; do [ "$prev" = --config ] && cp "$a" "${dir}/deployed.toml"; prev=$a; done\n`,
    { mode: 0o755 }
  );
  const run = Bun.spawnSync([SCRIPT, "apps/web-relay"], {
    cwd: repo,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch {
      return null;
    }
  };
  return {
    config: read("deployed.toml"),
    deployed: read("deployed")?.trim().split("\n") ?? null,
    exitCode: run.exitCode,
    shas,
  };
}

const release = (Status: string, label: string) => ({
  ImageRef: `registry.fly.io/hostedbyme:${label}`,
  Status,
});

it("relay-rollback-one-command: the previous release's image comes back with its own commit's fly.toml", () => {
  const { config, deployed, exitCode, shas } = rollbackOf(([older, newer]) => [
    release("complete", newer ?? ""),
    release("complete", older ?? ""),
  ]);
  expect(exitCode).toBe(0);
  expect(deployed?.slice(0, 6)).toStrictEqual([
    "deploy",
    "-a",
    "hostedbyme",
    "--rollback",
    "--image",
    `registry.fly.io/hostedbyme:${shas[0]}`,
  ]);
  expect(config).toBe('app = "hostedbyme"\n# older\nproxy_proto = false\n');
});

it("relay-rollback-one-command after a failed deploy: the last good release comes back, not the one before it", () => {
  const { config, deployed, exitCode, shas } = rollbackOf(([older, newer]) => [
    release("failed", "f".repeat(40)),
    release("complete", newer ?? ""),
    release("complete", older ?? ""),
  ]);
  expect(exitCode).toBe(0);
  expect(deployed?.[5]).toBe(`registry.fly.io/hostedbyme:${shas[1]}`);
  expect(config).toBe('app = "hostedbyme"\n# newer\nproxy_proto = true\n');
});

it("relay-rollback-one-command refuses: one release, or a previous image naming no commit, deploys nothing", () => {
  const single = rollbackOf(([, newer]) => [release("complete", newer ?? "")]);
  expect(single.exitCode).not.toBe(0);
  expect(single.deployed).toBeNull();
  const unlabelled = rollbackOf(([, newer]) => [
    release("complete", newer ?? ""),
    release("complete", "deployment-01M9DSY10FKEQ8YKRAACZJ0HJA"),
  ]);
  expect(unlabelled.exitCode).not.toBe(0);
  expect(unlabelled.deployed).toBeNull();
});
