import { describe, expect, test as it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { withScratchDir } from "../shared/script-cli";
import {
  releaseOutputDir,
  releaseOutputPath,
  releaseOutputRoot,
  removeLegacyOtaLink,
} from "./release-output";

describe("release-output", () => {
  it("resolves all release output folders under ~/Library/Application Support/Life Release", () => {
    const home = "/tmp/example-home";
    expect(releaseOutputRoot(home)).toBe(
      "/tmp/example-home/Library/Application Support/Life Release"
    );
    expect(releaseOutputPath("ota", home)).toBe(
      "/tmp/example-home/Library/Application Support/Life Release/ota"
    );
    expect(releaseOutputPath("dsyms", home)).toBe(
      "/tmp/example-home/Library/Application Support/Life Release/dsyms"
    );
    expect(releaseOutputPath("mac-build", home)).toBe(
      "/tmp/example-home/Library/Application Support/Life Release/mac-build"
    );
    expect(releaseOutputPath("install-build", home)).toBe(
      "/tmp/example-home/Library/Application Support/Life Release/install-build"
    );
  });

  it("moves legacy dsyms once with a single rename and leaves no symlink", async () => {
    await withScratchDir("release-output-dsyms-", (home) => {
      const legacy = join(home, "Library/Application Support/Life/voice/dsyms");
      mkdirSync(join(legacy, "UUID-1"), { recursive: true });
      writeFileSync(join(legacy, "UUID-1/build.json"), '{"commit":"abc"}\n');

      const resolved = releaseOutputDir("dsyms", { home });
      expect(resolved).toBe(releaseOutputPath("dsyms", home));
      expect(existsSync(legacy)).toBe(false);
      expect(readFileSync(join(resolved, "UUID-1/build.json"), "utf8")).toBe(
        '{"commit":"abc"}\n'
      );
    });
  });

  it("moves legacy ota once and keeps the old path linked so a running server still serves downloads until restarted", async () => {
    await withScratchDir("release-output-ota-", (home) => {
      const legacy = join(home, "Library/Application Support/Life/voice/ota");
      mkdirSync(join(legacy, "public"), { recursive: true });
      writeFileSync(join(legacy, "public/Life-1.ipa"), "ipa-bytes");

      const resolved = releaseOutputDir("ota", { home });
      expect(resolved).toBe(releaseOutputPath("ota", home));
      expect(readFileSync(join(resolved, "public/Life-1.ipa"), "utf8")).toBe(
        "ipa-bytes"
      );
      // An already-running OTA server holding the old path still finds the build through the symlink.
      expect(lstatSync(legacy).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(legacy, "public/Life-1.ipa"), "utf8")).toBe(
        "ipa-bytes"
      );

      // Once launchd restarts from the new path, removeLegacyOtaLink removes only the transition symlink.
      removeLegacyOtaLink(home);
      expect(existsSync(legacy)).toBe(false);
      expect(readFileSync(join(resolved, "public/Life-1.ipa"), "utf8")).toBe(
        "ipa-bytes"
      );
    });
  });

  it("does not overwrite when the new folder already exists", async () => {
    await withScratchDir("release-output-exists-", (home) => {
      const legacy = join(home, "Library/Application Support/Life/voice/dsyms");
      const target = releaseOutputPath("dsyms", home);
      mkdirSync(legacy, { recursive: true });
      mkdirSync(target, { recursive: true });
      writeFileSync(join(legacy, "old.txt"), "old");
      writeFileSync(join(target, "new.txt"), "new");

      const resolved = releaseOutputDir("dsyms", { home });
      expect(resolved).toBe(target);
      expect(readFileSync(join(target, "new.txt"), "utf8")).toBe("new");
      expect(existsSync(join(target, "old.txt"))).toBe(false);
      expect(readFileSync(join(legacy, "old.txt"), "utf8")).toBe("old");
    });
  });

  it("keeps going with the old folder untouched and logs when rename fails", async () => {
    await withScratchDir("release-output-fail-", (home) => {
      const legacy = join(home, "Library/Application Support/Life/voice/ota");
      mkdirSync(join(legacy, "public"), { recursive: true });
      writeFileSync(join(legacy, "public/build.json"), '{"build":"1"}');

      const logs: string[] = [];
      const resolved = releaseOutputDir("ota", {
        home,
        log: (msg) => {
          logs.push(msg);
        },
        rename: () => {
          throw new Error("EXDEV: cross-device link not permitted");
        },
      });
      expect(resolved).toBe(legacy);
      expect(existsSync(releaseOutputPath("ota", home))).toBe(false);
      expect(readFileSync(join(legacy, "public/build.json"), "utf8")).toBe(
        '{"build":"1"}'
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain("EXDEV");
    });
  });

  it("handles a concurrent move race without logging an error", async () => {
    await withScratchDir("release-output-race-", (home) => {
      const legacy = join(home, "Library/Application Support/Life/voice/dsyms");
      const target = releaseOutputPath("dsyms", home);
      mkdirSync(legacy, { recursive: true });

      const logs: string[] = [];
      const resolved = releaseOutputDir("dsyms", {
        home,
        log: (msg) => {
          logs.push(msg);
        },
        rename: () => {
          mkdirSync(target, { recursive: true });
          throw new Error("EEXIST: file already exists");
        },
      });
      expect(resolved).toBe(target);
      expect(logs).toHaveLength(0);
    });
  });

  it("ignores a dangling legacy symlink and moves a repo-relative install-build path", async () => {
    await withScratchDir("release-output-custom-", (home) => {
      const legacyOta = join(
        home,
        "Library/Application Support/Life/voice/ota"
      );
      mkdirSync(join(home, "Library/Application Support/Life/voice"), {
        recursive: true,
      });
      symlinkSync(join(home, "nonexistent"), legacyOta);
      expect(releaseOutputDir("ota", { home })).toBe(
        releaseOutputPath("ota", home)
      );
      expect(existsSync(releaseOutputPath("ota", home))).toBe(false);

      const legacyInstall = join(home, "repo/derived/install-build");
      mkdirSync(legacyInstall, { recursive: true });
      writeFileSync(join(legacyInstall, "marker"), "ok");
      const moved = releaseOutputDir("install-build", {
        home,
        legacyPath: legacyInstall,
      });
      expect(moved).toBe(releaseOutputPath("install-build", home));
      expect(existsSync(legacyInstall)).toBe(false);
      expect(readFileSync(join(moved, "marker"), "utf8")).toBe("ok");
    });
  });
});
