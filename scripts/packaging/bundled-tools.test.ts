import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";
import { bundledNotice, cloneAtRef } from "./bundled-tools";

test("every network's bridge has a pinned ref and a line in the notice", () => {
  for (const n of NETWORKS) {
    expect(n.ref).toBeTruthy();
    expect(bundledNotice()).toContain(`${n.label} bridge`);
  }
});

test("a bridge's clone is reused at its ref and made again when not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bridge-clone-"));
  const repo = join(dir, "repo");
  const src = join(dir, "src");
  const git = (cwd: string, ...args: string[]) =>
    execOk(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd,
    });
  await execOk(["git", "init", "-q", repo]);
  await git(repo, "commit", "-q", "--allow-empty", "-m", "one");
  await git(repo, "tag", "v1");
  await git(repo, "commit", "-q", "--allow-empty", "-m", "two");
  const url = `file://${repo}`;
  await cloneAtRef(url, "v1", src);
  await writeFile(join(src, "built"), "");
  await cloneAtRef(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(true);
  await git(src, "fetch", "-q", "origin", "HEAD");
  await git(src, "checkout", "-q", "FETCH_HEAD");
  await cloneAtRef(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(false);
  expect(existsSync(`${src}.partial`)).toBe(false);

  // Full commit SHA pins work the same way (e.g. mid-month upstream fixes between release tags).
  const sha = (await git(repo, "rev-parse", "HEAD")).trim();
  const shaSrc = join(dir, "sha-src");
  await cloneAtRef(url, sha, shaSrc);
  await writeFile(join(shaSrc, "built"), "");
  await cloneAtRef(url, sha, shaSrc);
  expect(existsSync(join(shaSrc, "built"))).toBe(true);
  await rm(dir, { force: true, recursive: true });
});
