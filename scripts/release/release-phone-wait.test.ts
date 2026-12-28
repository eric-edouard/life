import { describe, expect, test as it } from "bun:test";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { release } from "./release-main-fixture";

// tools/release-main.sh with the owner's compile command set: no accepted archive is a wait, never a failed commit.

const RELEASED =
  'echo "PHONE_COMPILED by the command"; echo "Life 20261216.1200 (abc1234, 1.0 MB)"; echo "Install page: https://phone.example.invalid/"; exit 0';
const NO_MAC =
  'echo PHONE_COMPILE_SET; echo "PHONE_NO_MAC command: exited 75; GitHub: no Mac"; exit 75';
const phone = (phoneBuild: string) =>
  release({ diverged: false, lane: "phone", phoneAt: 1, phoneBuild });
const mailsIn = (calls: string): number =>
  calls.match(/^resend emails send/gmu)?.length ?? 0;

describe("release-phone-wait", () => {
  it.concurrent("waits, mails once across two tries, and again after a release", async () => {
    // The stand-in reads which way to end from a file, so one machine can wait, release and wait.
    const result = await phone(
      `if [ -f "$HOME/release-now" ]; then ${RELEASED}; fi; ${NO_MAC}`
    );
    const again = async () => {
      await writeFile(join(result.state, "phone.at"), "1\n");
      await result.run("tick", "phone");
    };
    expect(result.read("phone.failed")).toBe("");
    expect(result.read("phone.released")).not.toBe(result.head);
    expect(result.read("release.log")).toContain("phone waits: no archive");
    await again();
    expect(mailsIn(result.callsNow())).toBe(1);
    await writeFile(join(result.state, "../release-now"), "");
    await again();
    expect(result.read("phone.released")).toBe(result.head);
    expect(result.read("release.log")).toContain("compiled by the command");
    expect(existsSync(join(result.state, "phone.nomac"))).toBe(false);
    await unlink(join(result.state, "../release-now"));
    await result.land("apps/ios/y.swift");
    await again();
    expect(mailsIn(result.callsNow())).toBeGreaterThan(1);
  });

  it.concurrent.each([
    ["before an archive", "echo PHONE_COMPILE_SET; exit 124", false],
    [
      "before an archive, force-killed",
      "echo PHONE_COMPILE_SET; exit 137",
      false,
    ],
    [
      "after the archive",
      "echo PHONE_COMPILE_SET; echo PHONE_ARCHIVE_ACCEPTED; exit 124",
      true,
    ],
    ["with the command unset", "exit 124", true],
    [
      "whose notes only name a marker",
      'echo "- PHONE_COMPILE_SET"; exit 124',
      true,
    ],
    ["that failed, not out of time", "echo PHONE_COMPILE_SET; exit 1", true],
    [
      "whose 1 MB launch check died (exit 65)",
      "echo PHONE_COMPILE_SET; exit 65",
      true,
    ],
    [
      "that could not check because simulator was unavailable (exit 75)",
      'echo "PHONE_NO_MAC no available iOS Simulator runtime with iPhone-Duo"; exit 75',
      false,
    ],
  ])(
    "a phone build %s ends as it should (%#)",
    async (_, phoneBuild, isFailed) => {
      const result = await phone(phoneBuild);
      expect(result.read("phone.failed") === result.head).toBe(isFailed);
    }
  );
});
