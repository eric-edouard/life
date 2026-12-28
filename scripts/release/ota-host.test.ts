import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkHostCompatibility,
  parseInfoPlistXml,
  readDevHostCommit,
  readInstalledHostInfo,
  REQUIRED_HOST_COMMIT,
} from "./ota-host";
import {
  checkOtaServerFolder,
  readOtaServerCode,
  servedNameOf,
} from "./ota-server-folder";

const ROOT = join(import.meta.dir, "../..");

const gitIn = (cwd: string, args: string[]): string => {
  const res = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`
    );
  }
  return new TextDecoder().decode(res.stdout).trim();
};

const plistXml = (
  version: string,
  updater = ""
): string => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LifeMainUpdater</key><string>${updater}</string>
</dict></plist>
`;

describe("ota-host: declared requirement", () => {
  it("declares a real 40-char commit SHA that is an ancestor of HEAD", () => {
    expect(REQUIRED_HOST_COMMIT).toMatch(/^[0-9a-f]{40}$/u);
    expect(gitIn(ROOT, ["cat-file", "-t", REQUIRED_HOST_COMMIT])).toBe(
      "commit"
    );
    const isAncestor = Bun.spawnSync(
      [
        "git",
        "-C",
        ROOT,
        "merge-base",
        "--is-ancestor",
        REQUIRED_HOST_COMMIT,
        "HEAD",
      ],
      { stderr: "ignore", stdout: "ignore" }
    );
    expect(isAncestor.exitCode).toBe(0);
  });

  it("bundles cleanly with the standalone OTA server folder", async () => {
    const code = await readOtaServerCode(import.meta.dir);
    expect(code.has("ota-host.ts")).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "ota-folder-"));
    try {
      await Promise.all(
        [...code].map(([name, text]) =>
          Bun.write(join(dir, servedNameOf(name)), text)
        )
      );
      await checkOtaServerFolder(dir);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("ota-host: Info.plist and compatibility checks", () => {
  it("parses public release and dev main Info.plist files without running Life.app", async () => {
    expect(parseInfoPlistXml(plistXml("1.5.0"))).toStrictEqual({
      isDevMain: false,
      version: "1.5.0",
    });
    expect(
      parseInfoPlistXml(
        plistXml("0.1.0", "/Users/example/tools/release-main.sh")
      )
    ).toStrictEqual({
      isDevMain: true,
      version: "0.1.0",
    });
    expect(parseInfoPlistXml("<plist></plist>")).toBeUndefined();

    const dir = await mkdtemp(join(tmpdir(), "ota-plist-"));
    try {
      const plistPath = join(dir, "Info.plist");
      await Bun.write(plistPath, plistXml("1.5.0"));
      expect(readInstalledHostInfo(plistPath)).toStrictEqual({
        isDevMain: false,
        version: "1.5.0",
      });
      expect(readInstalledHostInfo(join(dir, "missing.plist"))).toBeUndefined();

      const swappedPath = join(dir, "mac.swapped");
      await Bun.write(swappedPath, "abcdef123 at 2026-12-28 10:00:00\n");
      expect(readDevHostCommit(swappedPath)).toBe("abcdef123");
      expect(readDevHostCommit(join(dir, "missing.swapped"))).toBeUndefined();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("distinguishes too_old, compatible, unknown, and dev main builds against a real git history", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ota-host-repo-"));
    try {
      const repoDir = join(dir, "repo");
      await Bun.write(join(repoDir, "file.txt"), "v1\n");
      gitIn(repoDir, ["init", "-q"]);
      gitIn(repoDir, ["add", "file.txt"]);
      gitIn(repoDir, ["commit", "-q", "-m", "v1.5.0"]);
      const oldSha = gitIn(repoDir, ["rev-parse", "HEAD"]);
      gitIn(repoDir, ["tag", "v1.5.0"]);

      await Bun.write(join(repoDir, "file.txt"), "v2\n");
      gitIn(repoDir, ["commit", "-q", "-am", "contract change"]);
      const requiredSha = gitIn(repoDir, ["rev-parse", "HEAD"]);

      await Bun.write(join(repoDir, "file.txt"), "v3\n");
      gitIn(repoDir, ["commit", "-q", "-am", "later"]);
      const newerSha = gitIn(repoDir, ["rev-parse", "HEAD"]);

      const infoPlistPath = join(dir, "Info.plist");
      const swappedPath = join(dir, "mac.swapped");
      const config = { infoPlistPath, repoDir, swappedPath };

      // No requirement declared -> undefined.
      expect(checkHostCompatibility(config, undefined)).toBeUndefined();

      // Unreadable Info.plist -> unknown.
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        state: "unknown",
      });

      // Running v1.5.0 before any public release contains requiredSha -> too_old without neededVersion.
      await Bun.write(infoPlistPath, plistXml("1.5.0"));
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: "1.5.0",
        state: "too_old",
      });

      // Once v1.6.0 is tagged on newerSha, too_old names neededVersion "1.6.0" (ignoring patch/rc tags).
      gitIn(repoDir, ["tag", "v1.5.1", requiredSha]);
      gitIn(repoDir, ["tag", "v1.6.0-rc.12345678", newerSha]);
      gitIn(repoDir, ["tag", "v1.6.0", newerSha]);
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: "1.5.0",
        neededVersion: "1.6.0",
        state: "too_old",
      });

      // Host catches up to v1.6.0 (no rebuild of phone build) -> compatible.
      await Bun.write(infoPlistPath, plistXml("1.6.0"));
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: "1.6.0",
        state: "compatible",
      });

      // Unknown tag not yet fetched locally -> unknown (never claims compatible or too_old).
      await Bun.write(infoPlistPath, plistXml("1.7.0"));
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: "1.7.0",
        state: "unknown",
      });

      // Dev main build (Info.plist version 0.1.0 + LifeMainUpdater set): checks mac.swapped commit.
      await Bun.write(
        infoPlistPath,
        plistXml("0.1.0", "/Users/example/tools/release-main.sh")
      );
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        state: "unknown",
      });
      await Bun.write(
        swappedPath,
        `${oldSha.slice(0, 9)} at 2026-12-28 08:00:00\n`
      );
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: `dev (${oldSha.slice(0, 7)})`,
        neededVersion: "1.6.0",
        state: "too_old",
      });
      await Bun.write(
        swappedPath,
        `${newerSha.slice(0, 9)} at 2026-12-28 12:00:00\n`
      );
      expect(checkHostCompatibility(config, requiredSha)).toStrictEqual({
        currentVersion: `dev (${newerSha.slice(0, 7)})`,
        state: "compatible",
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
