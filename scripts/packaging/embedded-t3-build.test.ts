import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { execOk } from "@life/server/src/core/proc";

import { detachDmg, parseHdiutilMountPoint } from "../release/check-mac-dmg";
import {
  applyPatches,
  dedupeOnnxRuntimeDylibs,
  pruneEmbeddedT3BuildWaste,
  refuseChangedPatches,
  verifyOnnxRuntimeLoad,
} from "./embedded-t3-build";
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
  test("are the pinned patches, in order, each at its pinned sha256", async () => {
    expect(EMBEDDED_T3_PIN.patches.map((p) => p.file)).toEqual([
      "0003-host-thread-instructions.patch",
      "0004-tool-hooks.patch",
      "0005-pi-host-parity.patch",
      "0006-personal-config-off.patch",
      "0007-add-provider-account.patch",
      "0008-reasoning-role.patch",
      "0009-codex-account-local-files.patch",
      "0010-prompt-suggestions-allowlist.patch",
      "0011-background-compaction-codex-only.patch",
      "0012-resolve-model-selection.patch",
      "0013-claude-browser-code.patch",
      "0014-pi-openrouter-flash.patch",
      "0015-warm-host-mcp-gateway.patch",
      "0016-host-instructed-threads.patch",
      "0017-longer-idle-by-thread.patch",
      "0018-prepared-compaction.patch",
      "0019-purge-session-errors.patch",
      "0020-isolated-pi-rpc.patch",
      "0021-isolated-pi-session.patch",
      "0022-host-turn-admission.patch",
      "0023-host-mcp-approval-exempt.patch",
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

describe("Wave 1 lean bundle pruning and dylib deduplication (M6)", () => {
  test("pruneEmbeddedT3BuildWaste strips .map and .d.*ts while preserving runtime code, native modules, and licenses", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "dist"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });

    writeFileSync(join(dir, "dist", "server.mjs"), "export const ok = 1;\n");
    writeFileSync(join(dir, "dist", "server.mjs.map"), '{"version":3}\n');
    writeFileSync(join(dir, "dist", "server.d.ts"), "export const ok: 1;\n");
    writeFileSync(
      join(dir, "node_modules", "pkg", "index.d.mts"),
      "export {};\n"
    );
    writeFileSync(
      join(dir, "node_modules", "pkg", "index.d.cts"),
      "export {};\n"
    );
    writeFileSync(
      join(dir, "node_modules", "pkg", "index.js"),
      "module.exports = {};\n"
    );
    writeFileSync(join(dir, "node_modules", "pkg", "LICENSE"), "MIT\n");

    const result = await pruneEmbeddedT3BuildWaste(dir);
    expect(result.filesRemoved).toBe(4);
    expect(result.bytesRemoved).toBeGreaterThan(0);
    expect(existsSync(join(dir, "dist", "server.mjs.map"))).toBe(false);
    expect(existsSync(join(dir, "dist", "server.d.ts"))).toBe(false);
    expect(existsSync(join(dir, "node_modules", "pkg", "index.d.mts"))).toBe(
      false
    );
    expect(existsSync(join(dir, "node_modules", "pkg", "index.d.cts"))).toBe(
      false
    );
    expect(existsSync(join(dir, "dist", "server.mjs"))).toBe(true);
    expect(existsSync(join(dir, "node_modules", "pkg", "index.js"))).toBe(true);
    expect(existsSync(join(dir, "node_modules", "pkg", "LICENSE"))).toBe(true);
  });

  test("dedupeOnnxRuntimeDylibs symlinks identical darwin libonnxruntime copies and refuses mismatched files", async () => {
    const nm = scratch();
    const darwinDir = join(
      nm,
      "onnxruntime-node",
      "bin",
      "napi-v6",
      "darwin",
      "arm64"
    );
    mkdirSync(darwinDir, { recursive: true });
    const bytes = Buffer.from("fake-macho-onnx-payload");
    writeFileSync(join(darwinDir, "libonnxruntime.1.31.1.dylib"), bytes);
    writeFileSync(join(darwinDir, "libonnxruntime.1.dylib"), bytes);

    const res = await dedupeOnnxRuntimeDylibs(nm);
    expect(res.deduped).toStrictEqual([
      join(
        "onnxruntime-node",
        "bin",
        "napi-v6",
        "darwin",
        "arm64",
        "libonnxruntime.1.dylib"
      ),
    ]);
    expect(res.bytesSaved).toBe(bytes.byteLength);
    expect(
      lstatSync(join(darwinDir, "libonnxruntime.1.dylib")).isSymbolicLink()
    ).toBe(true);
    expect(readlinkSync(join(darwinDir, "libonnxruntime.1.dylib"))).toBe(
      "libonnxruntime.1.31.1.dylib"
    );

    // Mismatched bytes must NOT be replaced with a symlink.
    const nm2 = scratch();
    const darwinDir2 = join(
      nm2,
      "onnxruntime-node",
      "bin",
      "napi-v6",
      "darwin",
      "arm64"
    );
    mkdirSync(darwinDir2, { recursive: true });
    writeFileSync(join(darwinDir2, "libonnxruntime.1.31.1.dylib"), "version-a");
    writeFileSync(join(darwinDir2, "libonnxruntime.1.dylib"), "version-b");
    const res2 = await dedupeOnnxRuntimeDylibs(nm2);
    expect(res2.deduped).toStrictEqual([]);
    expect(
      lstatSync(join(darwinDir2, "libonnxruntime.1.dylib")).isSymbolicLink()
    ).toBe(false);
  });

  if (process.platform === "darwin") {
    test("ditto --norsrc drops AppleDouble xattrs while preserving codesign and ULMO DMG mounts cleanly", async () => {
      const dir = scratch();
      const app = join(dir, "Test.app");
      mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
      mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
      await execOk([
        "cp",
        "/usr/bin/true",
        join(app, "Contents", "MacOS", "Test"),
      ]);
      writeFileSync(
        join(app, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Test</string>
  <key>CFBundleIdentifier</key><string>app.life.test.m6</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1.0</string>
</dict></plist>`
      );
      const resource = join(app, "Contents", "Resources", "data.txt");
      writeFileSync(resource, "hello\n");
      await execOk(["xattr", "-w", "com.example.noise", "1", resource]);
      await execOk(["codesign", "--force", "--sign", "-", app]);

      const zip = join(dir, "Test.zip");
      await execOk(
        ["ditto", "-c", "-k", "--norsrc", "--keepParent", app, zip],
        { env: { ...process.env, COPYFILE_DISABLE: "1" } }
      );
      const listing = (await execOk(["zipinfo", "-1", zip])).split("\n");
      expect(
        listing.filter(
          (entry) => entry.includes("/._") || entry.startsWith("__MACOSX/")
        )
      ).toStrictEqual([]);

      const unpacked = join(dir, "unpacked");
      mkdirSync(unpacked);
      await execOk(["ditto", "-x", "-k", zip, unpacked]);
      await execOk([
        "codesign",
        "--verify",
        "--deep",
        "--strict",
        join(unpacked, "Test.app"),
      ]);

      const stage = join(dir, "stage");
      mkdirSync(stage);
      await execOk(["ditto", "--norsrc", app, join(stage, "Test.app")], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      const dmg = join(dir, "Test.dmg");
      await execOk([
        "hdiutil",
        "create",
        "-volname",
        "Test",
        "-srcfolder",
        stage,
        "-format",
        "ULMO",
        dmg,
      ]);
      expect(readFileSync(dmg).byteLength).toBeGreaterThan(0);

      // Actually mount the ULMO DMG read-only, verify codesign inside the mounted app, and detach cleanly.
      const plist = await execOk([
        "hdiutil",
        "attach",
        "-nobrowse",
        "-readonly",
        "-plist",
        dmg,
      ]);
      const mount = parseHdiutilMountPoint(plist);
      try {
        await execOk([
          "codesign",
          "--verify",
          "--deep",
          "--strict",
          join(mount, "Test.app"),
        ]);
      } finally {
        await detachDmg(mount);
      }
      expect(existsSync(mount)).toBe(false);
    }, 30_000);

    test("verifyOnnxRuntimeLoad fails closed on broken native binding and passes when loadable", async () => {
      const broken = scratch();
      mkdirSync(join(broken, "node_modules", "onnxruntime-node"), {
        recursive: true,
      });
      mkdirSync(join(broken, "bin"), { recursive: true });
      writeFileSync(
        join(broken, "node_modules", "onnxruntime-node", "index.js"),
        'throw new Error("dlopen failed");\n'
      );
      await execOk(["cp", process.execPath, join(broken, "bin", "node")]);
      await expect(verifyOnnxRuntimeLoad(broken)).rejects.toThrow();

      // Negative -> positive proof: when onnxruntime-node exports InferenceSession cleanly, load passes.
      writeFileSync(
        join(broken, "node_modules", "onnxruntime-node", "index.js"),
        "module.exports = { InferenceSession: function () {} };\n"
      );
      await verifyOnnxRuntimeLoad(broken);
    });
  }
});
