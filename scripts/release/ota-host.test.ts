import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkHostCompatibility,
  parseInfoPlistXml,
  readDevHostCommit,
  readInstalledHostInfo,
  REQUIRED_HOST_PR,
  resolveRequiredHostCommit,
} from "./ota-host";
import {
  checkOtaServerFolder,
  readOtaServerCode,
  servedNameOf,
} from "./ota-server-folder";

const ROOT = join(import.meta.dir, "../..");
const PR_6222_SHA = "3df04a29fdf28f6a3f7d0de024adda85594e1de9";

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

const plistXml = (version: string, updater = ""): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LifeMainUpdater</key><string>${updater}</string>
</dict></plist>
`;

describe("ota-host: declared requirement", () => {
  it("declares a positive PR number and resolves #6222 to its first-parent squash commit", () => {
    expect(Number.isInteger(REQUIRED_HOST_PR) && REQUIRED_HOST_PR > 0).toBe(
      true
    );
    expect(resolveRequiredHostCommit(ROOT, "HEAD", 6222)).toBe(PR_6222_SHA);
  });

  it("ignores mentions and reverts and fails loudly when the PR is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ota-pr-resolve-"));
    try {
      await Bun.write(join(dir, "file.txt"), "1\n");
      gitIn(dir, ["init", "-q"]);
      gitIn(dir, ["add", "file.txt"]);
      gitIn(dir, ["commit", "-q", "-m", "Base (#100)"]);
      await Bun.write(join(dir, "file.txt"), "2\n");
      gitIn(dir, [
        "commit",
        "-q",
        "-am",
        "Follow-up to (#6222): tweak (#6223)",
      ]);
      await Bun.write(join(dir, "file.txt"), "3\n");
      gitIn(dir, ["commit", "-q", "-am", 'Revert "Voice auth (#6222)"']);
      await Bun.write(join(dir, "file.txt"), "4\n");
      gitIn(dir, ["commit", "-q", "-am", 'Revert "Voice auth" (#6222)']);
      await Bun.write(join(dir, "file.txt"), "5\n");
      gitIn(dir, ["commit", "-q", "-am", "Mentions #6222 in title"]);

      expect(() => resolveRequiredHostCommit(dir, "HEAD", 6222)).toThrow(
        /Cannot resolve REQUIRED_HOST_PR #6222/u
      );

      await Bun.write(join(dir, "file.txt"), "6\n");
      gitIn(dir, ["commit", "-q", "-am", "Real contract change (#6222)"]);
      const expected = gitIn(dir, ["rev-parse", "HEAD"]);
      expect(resolveRequiredHostCommit(dir, "HEAD", 6222)).toBe(expected);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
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

  it("treats timed-out or failed git (non-0/1 exit code) as unknown, never too_old", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ota-host-timeout-"));
    try {
      const infoPlistPath = join(dir, "Info.plist");
      await Bun.write(infoPlistPath, plistXml("1.5.0"));
      const config = { infoPlistPath, repoDir: dir };
      const result = checkHostCompatibility(
        config,
        PR_6222_SHA,
        (_repoDir, args) =>
          args[0] === "rev-parse"
            ? { exitCode: 0, stdout: "" }
            : { exitCode: -1, stdout: "" }
      );
      expect(result).toStrictEqual({
        currentVersion: "1.5.0",
        state: "unknown",
      });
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
