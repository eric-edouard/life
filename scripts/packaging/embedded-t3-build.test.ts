import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";

import { applyPatches, refuseChangedPatches } from "./embedded-t3-build";
import { EMBEDDED_T3_PATCHES, EMBEDDED_T3_PIN } from "./embedded-t3-pin";

// The build's patch steps, fail closed: the shipped patches are the pinned ones, a changed one refuses the build, and
// each applies whole, in order, or the build stops. A made-up source stands in for T3's.

const made: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-t3-patches-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A patch turning line `from` of `file` into `to` (a one-line file). */
const patchOf = (file: string, from: string, to: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;

describe("the shipped patches", () => {
  test("are the pinned seven, in order, each at its pinned sha256", async () => {
    expect(EMBEDDED_T3_PIN.patches.map((p) => p.file)).toEqual([
      "0003-host-thread-instructions.patch",
      "0004-tool-hooks.patch",
      "0005-pi-host-parity.patch",
      "0006-personal-config-off.patch",
      "0007-add-provider-account.patch",
      "0008-reasoning-role.patch",
      "0009-codex-primary-home.patch",
    ]);
    await refuseChangedPatches(EMBEDDED_T3_PIN.patches, EMBEDDED_T3_PATCHES);
  });

  test("a changed patch refuses the build", async () => {
    const dir = scratch();
    cpSync(EMBEDDED_T3_PATCHES, dir, { recursive: true });
    writeFileSync(
      join(dir, "0003-host-thread-instructions.patch"),
      "changed\n"
    );
    await expect(
      refuseChangedPatches(EMBEDDED_T3_PIN.patches, dir)
    ).rejects.toThrow("patch 0003-host-thread-instructions.patch: sha256 ");
  });
});

describe("applying the patches", () => {
  const setUp = (second: string) => {
    const root = scratch();
    const src = join(root, "src");
    const patchesDir = join(root, "patches");
    mkdirSync(src);
    mkdirSync(patchesDir);
    writeFileSync(join(src, "one.txt"), "one\n");
    const first = patchOf("one.txt", "one", "two");
    writeFileSync(join(patchesDir, "0001-first.patch"), first);
    writeFileSync(join(patchesDir, "0002-second.patch"), second);
    const patches = [
      { file: "0001-first.patch", purpose: "one", sha256: sha256Hex(first) },
      { file: "0002-second.patch", purpose: "two", sha256: sha256Hex(second) },
    ];
    return { patches, patchesDir, root, src };
  };

  test("each applies in order, the second over the first's change", async () => {
    const s = setUp(patchOf("one.txt", "two", "three"));
    await applyPatches(s.src, s.patches, s.patchesDir, s.root);
    expect(await Bun.file(join(s.src, "one.txt")).text()).toBe("three\n");
  });

  test("a patch that does not apply stops the build", async () => {
    const s = setUp(patchOf("one.txt", "one", "three"));
    await expect(
      applyPatches(s.src, s.patches, s.patchesDir, s.root)
    ).rejects.toThrow("patch 0002-second.patch does not apply");
  });
});
