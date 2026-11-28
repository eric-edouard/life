import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/networks";
import { bundledNotice, cloneAtTag } from "./bundled-tools";

test("every network's bridge has a pinned tag and a line in the notice", () => {
  for (const n of NETWORKS) {
    expect(n.tag).toBeTruthy();
    expect(bundledNotice()).toContain(`${n.label} bridge`);
  }
});

test("a bridge's clone is reused at its tag and made again when not", async () => {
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
  await cloneAtTag(url, "v1", src);
  await writeFile(join(src, "built"), "");
  await cloneAtTag(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(true);
  await git(src, "fetch", "-q", "origin", "HEAD");
  await git(src, "checkout", "-q", "FETCH_HEAD");
  await cloneAtTag(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(false);
  expect(existsSync(`${src}.partial`)).toBe(false);
  await rm(dir, { force: true, recursive: true });
});
