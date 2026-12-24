import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import {
  adminCommandProblemOf,
  commandLineOf,
  readAdminUses,
} from "./admin-command";

// What one admin command may be: he reads exactly what runs, only a program that root alone can change runs, and every
// other program's file it names is told and hashed.

const made = () => realpathSync(mkdtempSync(join(tmpdir(), "life-admin-")));

describe.skipIf(WINDOWS)("an admin command", () => {
  test("is drawn as a shell would need it", () => {
    expect(commandLineOf(["/usr/bin/true", "a b", "it's", "--x=1", ""])).toBe(
      "/usr/bin/true 'a b' 'it'\\''s' --x=1 ''"
    );
  });

  test("takes a system program with plain words in any language", () => {
    expect(adminCommandProblemOf(["/usr/bin/true", "café ไทย"])).toBe(false);
  });

  test("is refused with anything he couldn't read, or too long to read", () => {
    for (const bad of [
      "a\nb",
      "a\tb",
      "a\u0007",
      "a\u200Bb",
      "a\u202Eb",
      "a\u00A0b",
      "a\u2800",
      "a\uE000",
    ]) {
      expect(adminCommandProblemOf(["/usr/bin/true", bad])).toContain(
        "character"
      );
    }
    expect(
      adminCommandProblemOf(["/usr/bin/true", "a".repeat(1000)])
    ).toContain("longer");
  });

  test("is refused with right-to-left letters, which can be drawn swapped", () => {
    expect(
      adminCommandProblemOf(["/usr/bin/true", "\u05D0", "\u05D1"])
    ).toContain("right-to-left");
    expect(
      adminCommandProblemOf(["/usr/bin/true", "\u0645\u0644\u0641"])
    ).toContain("right-to-left");
  });

  test("refuses to show a used path with right-to-left letters", async () => {
    const link = join(made(), "used");
    const target = join(made(), "\u05D0.txt");
    writeFileSync(target, "x\n");
    symlinkSync(target, link);
    await expect(readAdminUses(["/bin/cat", link])).rejects.toThrow(
      "right-to-left"
    );
  });

  test("runs only a program by its own path that root alone can change", () => {
    const dir = made();
    const script = join(dir, "script");
    writeFileSync(script, "#!/bin/sh\n");
    chmodSync(script, 0o755);
    const link = join(dir, "link");
    symlinkSync("/usr/bin/true", link);
    for (const [program, why] of [
      ["true", "full path"],
      ["/usr/bin/../bin/true", "own real path"],
      [link, "own real path"],
      ["/usr/bin", "not a program"],
      ["/usr/bin/made-up-program", "can't be read"],
      [script, "other programs could change"],
    ]) {
      expect(adminCommandProblemOf([program ?? ""])).toContain(why ?? "");
    }
  });

  test("names what else it uses that another program could change, by where it leads, and hashes files", async () => {
    const dir = made();
    const file = join(dir, "setup.pkg");
    writeFileSync(file, "made up");
    const link = join(dir, "link");
    symlinkSync(file, link);
    const missing = join(dir, "not-there", "yet");
    const uses = await readAdminUses([
      "/usr/bin/true",
      "-pkg",
      link,
      `--from=${file}`,
      missing,
      dir,
      "/etc/hosts",
      "/usr/bin/true",
    ]);
    expect(uses.map((u) => u.path)).toEqual([file, missing, dir]);
    expect(uses[0]?.sha256).toHaveLength(64);
    expect(uses.slice(1).map((u) => u.sha256)).toEqual([undefined, undefined]);
  });
});
