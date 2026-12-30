import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { fullReleaseNotesOf } from "../packaging/bundle-release-notes";
import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { releaseNotesBodyOf } from "./embed-release-notes";
import { completeRelease, startRelease } from "./release-cut";
import {
  fakeReleaseIo,
  initReleaseRepo,
  OWNER_EXECUTABLE,
  TEST_TIMEOUT_MS,
  tokenFrom,
} from "./release-cut-fixture";
import { readPending } from "./release-cut-state";
import { releaseRange, verifiedNotes } from "./release-notes";
import type { ReleaseSide } from "./release-only";
import { onlySideOf, parseOnly } from "./release-only";

const COMMIT = "a".repeat(40);
const headerWith = (...lines: string[]) =>
  [
    "Life v1.9.0",
    `Commit: ${COMMIT}`,
    "Since: v1.8.0",
    "Voice server contract: unchanged",
    ...lines,
    "Independent privacy audit: safe",
    "",
    "Notes.",
    "",
  ].join("\n");

describe("which side a release ships", () => {
  it("reads only the header's own line", () => {
    expect(onlySideOf(headerWith("Ships: host"))).toBe("host");
    expect(onlySideOf(headerWith("Ships: mobile"))).toBe("mobile");
    for (const message of [
      headerWith(),
      `${headerWith()}Ships: host\n`,
      headerWith("Ships: both"),
      headerWith("Ships: Host"),
      headerWith("Ships:  host"),
      headerWith("Ships: host "),
      headerWith("Ships:"),
      headerWith("Ships: host").replaceAll("\n", "\r\n"),
      "Speculative release candidate for v1.9.0\nShips: host\n",
    ]) {
      expect(onlySideOf(message)).toBeUndefined();
    }
    expect(parseOnly(undefined)).toBeUndefined();
    expect(() => parseOnly("phone")).toThrow("--only takes host or mobile");
  });

  it("keeps the header out of the notes people read", () => {
    for (const side of ["host", "mobile"]) {
      const message = headerWith(`Ships: ${side}`);
      expect(releaseNotesBodyOf(message, "1.9.0")).toBe("Notes.");
      expect(fullReleaseNotesOf(message)).toBe("Notes.\n");
    }
    expect(() =>
      releaseNotesBodyOf(headerWith("Ships: host", "Ships: mobile"), "1.9.0")
    ).toThrow("verified header");
  });
});

const released = async (
  cwd: string,
  fake: ReturnType<typeof fakeReleaseIo>,
  only: ReleaseSide
) => {
  const started = await startRelease(fake.io, undefined, only);
  const brief = fake.launches.at(-1)?.brief ?? "";
  const notesFile = join(cwd, ".git", "notes.md");
  await writeFile(notesFile, "Something new.\n");
  const done = await completeRelease(fake.io, {
    audit: "safe",
    notesFile,
    token: tokenFrom(brief),
    version: started.version,
  });
  return { ...done, brief };
};

describe("a release of one side", () => {
  it(
    "signs the choice into the tag, and the next notes cover what a skipped side missed",
    async () => {
      using dir = testWorkspace();
      const run = initReleaseRepo(dir.path);
      const published = ["v0.9.0"];
      const fake = fakeReleaseIo(dir.path, { readPublished: () => published });
      const promote = (subject: string, patchTag: string) => {
        run("commit", "--allow-empty", "-m", subject);
        run("update-ref", "refs/remotes/origin/production", "HEAD");
        run("tag", patchTag);
      };
      const retag = (version: string, message: string) =>
        run("tag", "-f", "-a", "--cleanup=verbatim", version, "-m", message);
      run("tag", "v0.9.0");

      promote("First work", "v0.9.1");
      const host = await released(dir.path, fake, "host");
      expect(onlySideOf(host.message)).toBe("host");
      expect(host.brief).toContain("ships only the host (Mac and Windows)");
      expect(host.brief).toContain("at v0.9.0");
      // The host alone never enters the phone's delivery.
      expect(
        (await readPending(fake.io.common))?.awaitingTestFlight
      ).toBeUndefined();
      const verify = () =>
        verifiedNotes(dir.path, host.version, host.commit, ["v0.9.0"]);
      expect(verify().trim()).toBe(host.message.trim());
      for (const bad of [
        "Ships: host\nShips: mobile",
        "Ships: all",
        "Ships: host ",
      ]) {
        retag(host.version, host.message.replace("Ships: host", bad));
        expect(verify).toThrow("Missing release notes");
      }
      retag(host.version, host.message);
      published.push(host.version);

      promote("Second work", "v0.10.1");
      const mobile = await released(dir.path, fake, "mobile");
      expect(mobile.message).toContain(`Since: ${host.version}\n`);
      expect(mobile.message).toContain("\nShips: mobile\n");
      expect(mobile.brief).toContain("First work");
      expect(mobile.brief).toContain(`at ${host.version}`);
      expect((await readPending(fake.io.common))?.awaitingTestFlight).toBe(
        true
      );
      published.push(mobile.version);

      promote("Third work", "v0.11.1");
      const both = releaseRange(dir.path, undefined, false, published);
      expect(both.previous).toBe(mobile.version);
      expect(both.since).toBe(host.version);
      expect(both.header).not.toContain("Ships:");
    },
    TEST_TIMEOUT_MS
  );
});

describe("what the release workflow builds", () => {
  it(
    "leaves the other side out, and builds a Mac change that a mobile release passed over",
    async () => {
      using dir = testWorkspace();
      const run = initReleaseRepo(dir.path);
      run("tag", "v1.8.0");
      await mkdir(join(dir.path, "apps/mac"), { recursive: true });
      await writeFile(join(dir.path, "apps/mac/App.swift"), "// changed\n");
      run("add", ".");
      run("commit", "-m", "Mac change");
      run("tag", "v1.9.0");
      run("commit", "--allow-empty", "-m", "Later");
      const gh = join(dir.path, "gh");
      await writeFile(
        gh,
        "#!/bin/sh\necho Life-1.8.0.zip\necho LifeApp-1.8.0-full.nupkg\n"
      );
      await chmod(gh, OWNER_EXECUTABLE);
      await mkdir(join(dir.path, "dist"));
      const planOf = async (...ships: string[]) => {
        await writeFile(
          join(dir.path, "dist/approved-notes.md"),
          headerWith(...ships).replace("Since: v1.8.0", "Since: v1.9.0")
        );
        const { code, stdout } = execSyncResult(
          [process.execPath, join(import.meta.dir, "release-platforms.ts")],
          {
            cwd: dir.path,
            env: {
              ...process.env,
              GITHUB_EVENT_NAME: "push",
              GITHUB_OUTPUT: join(dir.path, "dist/output"),
              GITHUB_SHA: run("rev-parse", "HEAD"),
              PATH: `${dir.path}:${process.env.PATH ?? ""}`,
              WINDOWS_ENABLED: "enabled",
            },
          }
        );
        expect(code).toBe(0);
        return stdout;
      };
      const plan = (mac: boolean, mobile: boolean) =>
        `previous=v1.9.0\nmac=${mac}\nwindows=false\nmobile=${mobile}\n`;
      expect(await planOf()).toBe(plan(true, true));
      expect(await planOf("Ships: host")).toBe(plan(true, false));
      expect(await planOf("Ships: mobile")).toBe(plan(false, true));
    },
    TEST_TIMEOUT_MS
  );
});
