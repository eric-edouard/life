import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resticBinaryPath } from "@life/server/src/core/platform";
import { z } from "zod";

import { copyGoogleClient } from "./google-client";
import { copyTelegramApp } from "./telegram-app";
import {
  EXCLUDED_BUNDLED_GIT_TAR_PATHS,
  nupkgAppPrefix,
  pruneAndVerifyBundledGit,
  renameRestic,
  REQUIRED_BUNDLED_GIT_FILES,
  stageLocalSpeech,
  stageWindowsFfmpeg,
  stageWindowsLlama,
  vpkArgs,
} from "./windows";

const args = {
  icon: "/b/life.ico",
  outDir: "/b/releases",
  packDir: "/b/app",
  version: "1.2.3",
};

const packed = [
  "pack",
  "--packId",
  "LifeApp",
  "--packVersion",
  "1.2.3",
  "--packDir",
  "/b/app",
  "--mainExe",
  "life.exe",
  "--packTitle",
  "Life",
  "--icon",
  "/b/life.ico",
  "--outputDir",
  "/b/releases",
  "--channel",
  "win",
  "--skipVeloAppCheck",
  "--framework",
  "vcredist143-x64",
  "--shortcuts",
  "StartMenuRoot",
];

test("vpk packs the app under Velopack's package id, into the win channel's feed", () => {
  const packedOnWindows = vpkArgs({ ...args, platform: "win32" });
  expect(packedOnWindows).toEqual(packed);
  // Never the id `Life`: Velopack's uninstall deletes `%LOCALAPPDATA%\<id>`, which holds his data.
  expect(packedOnWindows[packedOnWindows.indexOf("--packId") + 1]).toBe(
    "LifeApp"
  );
});

// vpk packs for its own host unless told otherwise: on the Mac it would pack macOS.
test("vpk packs for Windows when the build runs on another system", () => {
  expect(vpkArgs({ ...args, platform: "darwin" })).toEqual([
    "[win]",
    ...packed,
  ]);
  expect(vpkArgs({ ...args, noPortable: true, platform: "win32" })).toEqual([
    ...packed,
    "--noPortable",
  ]);
});

test("nupkgAppPrefix finds the single lib/<tfm> folder carrying life.exe", () => {
  expect(
    nupkgAppPrefix(
      "[Content_Types].xml\nLifeApp.nuspec\nlib/net45/life.exe\nlib/net45/resources/rollback-shape.txt\n"
    )
  ).toBe("lib/net45");
  expect(() => nupkgAppPrefix("[Content_Types].xml\n")).toThrow(
    "expected one lib/<tfm>/life.exe in nupkg, found 0"
  );
  expect(() =>
    nupkgAppPrefix("lib/net45/life.exe\nlib/net8.0/life.exe\n")
  ).toThrow("expected one lib/<tfm>/life.exe in nupkg, found 2");
});

// restic's zip unpacks restic_<version>_windows_amd64.exe; the code runs `restic` off tools\bin.
test("restic's unpacked exe becomes restic.exe, whatever its version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-windows-"));
  await writeFile(join(dir, "restic_0.19.1_windows_amd64.exe"), "");
  await renameRestic(dir);
  expect(await readdir(dir)).toEqual(["restic.exe"]);
});

test("restic's rename fails loudly when the zip gave none or several exes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-windows-"));
  await expect(renameRestic(dir)).rejects.toThrow("expected one restic_*.exe");
  await writeFile(join(dir, "restic_1_windows_amd64.exe"), "");
  await writeFile(join(dir, "restic_2_windows_amd64.exe"), "");
  await expect(renameRestic(dir)).rejects.toThrow("expected one restic_*.exe");
});

test("stageWindowsFfmpeg keeps ffmpeg.exe, the DLLs beside it and its licence, and fails without ffmpeg.exe", async () => {
  const app = await mkdtemp(join(tmpdir(), "life-win-ffmpeg-"));
  const unpackOf =
    (files: string[]) =>
    async (_pin: unknown, dest: string): Promise<void> => {
      await mkdir(join(dest, "ffmpeg-n9", "bin"), { recursive: true });
      await writeFile(join(dest, "ffmpeg-n9", "LICENSE.txt"), "LGPL");
      for (const file of files) {
        await writeFile(join(dest, "ffmpeg-n9", "bin", file), "");
      }
    };
  try {
    await stageWindowsFfmpeg(
      app,
      unpackOf(["avcodec-63.dll", "ffmpeg.exe", "ffplay.exe", "ffprobe.exe"])
    );
    expect((await readdir(join(app, "tools", "bin"))).toSorted()).toEqual([
      "avcodec-63.dll",
      "ffmpeg.exe",
    ]);
    expect(await readdir(join(app, "licenses"))).toEqual([
      "ffmpeg-LICENSE.txt",
    ]);
    const broken = join(app, "broken");
    await expect(stageWindowsFfmpeg(broken, unpackOf([]))).rejects.toThrow(
      "no ffmpeg.exe"
    );
    expect(await readdir(broken)).not.toContain(".ffmpeg-staging");
  } finally {
    await rm(app, { force: true, recursive: true });
  }
});

test("stageWindowsLlama keeps llama-server.exe, its runtime DLLs and OpenMP license, drops unrelated tools, and fails when llama-server.exe is missing", async () => {
  const app = await mkdtemp(join(tmpdir(), "life-win-llama-"));
  try {
    await stageWindowsLlama(app, async (_pin, dest) => {
      await mkdir(dest, { recursive: true });
      for (const file of [
        "llama-server.exe",
        "llama-server-impl.dll",
        "llama-common.dll",
        "llama.dll",
        "mtmd.dll",
        "ggml.dll",
        "ggml-base.dll",
        "ggml-cpu-x64.dll",
        "ggml-cpu-zen4.dll",
        "libomp.dll",
        "LICENSE-LLVM-OpenMP",
        "llama-cli.exe",
        "llama-connect.exe",
      ]) {
        await writeFile(join(dest, file), file);
      }
    });
    expect((await readdir(join(app, "llama"))).sort()).toEqual([
      "ggml-base.dll",
      "ggml-cpu-x64.dll",
      "ggml-cpu-zen4.dll",
      "ggml.dll",
      "libomp.dll",
      "llama-common.dll",
      "llama-server-impl.dll",
      "llama-server.exe",
      "llama.dll",
      "mtmd.dll",
    ]);
    expect(existsSync(join(app, "licenses", "LICENSE-LLVM-OpenMP"))).toBe(true);
    expect(existsSync(join(app, ".llama-staging"))).toBe(false);

    const broken = await mkdtemp(join(tmpdir(), "life-win-llama-broken-"));
    try {
      await expect(
        stageWindowsLlama(broken, async (_pin, dest) => {
          await mkdir(dest, { recursive: true });
          await writeFile(join(dest, "ggml.dll"), "ggml");
        })
      ).rejects.toThrow("missing llama-server.exe");
      expect(existsSync(join(broken, ".llama-staging"))).toBe(false);
    } finally {
      await rm(broken, { force: true, recursive: true });
    }
  } finally {
    await rm(app, { force: true, recursive: true });
  }
});

test("resticBinaryPath matches packaging layout on Windows and macOS", () => {
  expect(resticBinaryPath("/pkg/app", "win32")).toBe(
    join("/pkg/app", "tools", "bin", "restic.exe")
  );
  expect(resticBinaryPath("/pkg/Helpers", "darwin")).toBe(
    join("/pkg/Helpers", "restic")
  );
});

test("windows-google-registration: allow a Desktop app registration, never an account export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-google-fixture-"));
  const file = join(dir, "client.json");
  const installed = {
    client_id: "sample.apps.googleusercontent.com",
    client_secret: "sample",
    redirect_uris: ["http://localhost"],
  };
  try {
    await writeFile(file, "malformed sample");
    await expect(copyGoogleClient(dir, file)).rejects.toThrow(
      "Invalid Google Desktop OAuth JSON"
    );
    for (const doc of [
      { web: installed },
      { installed, refresh_token: "sample" },
      { installed: { ...installed, access_token: "sample" } },
      { installed: { ...installed, redirect_uris: [{ token: "sample" }] } },
    ]) {
      await writeFile(file, JSON.stringify(doc));
      await expect(copyGoogleClient(dir, file)).rejects.toThrow(
        "Desktop OAuth"
      );
      expect(await readdir(dir)).toEqual(["client.json"]);
    }
    await writeFile(file, JSON.stringify({ installed }));
    await copyGoogleClient(dir, file);
    expect(
      JSON.parse(await readFile(join(dir, "google-client.json"), "utf8"))
    ).toEqual({ installed });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a build carries Telegram's registration alone, or says it has none", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-telegram-app-"));
  const app = { api_hash: "0123456789abcdef".repeat(2), api_id: 42 };
  try {
    await copyTelegramApp(dir, "");
    await expect(copyTelegramApp(dir, "{")).rejects.toThrow("Expected");
    for (const wrong of [
      null,
      { ...app, api_id: "42" },
      { ...app, api_hash: "short" },
      { ...app, session: "sample" },
    ]) {
      await expect(copyTelegramApp(dir, JSON.stringify(wrong))).rejects.toThrow(
        "Expected Telegram's registration"
      );
    }
    expect(await readdir(dir)).toEqual([]);
    await copyTelegramApp(dir, JSON.stringify(app));
    expect(
      JSON.parse(await readFile(join(dir, "telegram-app.json"), "utf8"))
    ).toEqual(app);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Windows speech package contains the offline check and locked software without weights", async () => {
  const root = await mkdtemp(join(tmpdir(), "life-win-speech-"));
  try {
    await stageLocalSpeech(root);
    const at = join(root, "resources", "identity");
    expect((await readdir(at)).sort()).toEqual([
      "app.py",
      "audio.py",
      "check.py",
      "dictation.py",
      "fixtures",
      "models.py",
      "pyproject.toml",
      "scheduler.py",
      "server.py",
      "state.py",
      "uv.lock",
      "version.json",
    ]);
    const version = z
      .object({ build: z.string(), runtime: z.string() })
      .parse(JSON.parse(await readFile(join(at, "version.json"), "utf8")));
    expect(version.build).toMatch(/^[a-f0-9]{16}$/);
    expect(version.runtime).toMatch(/^[a-f0-9]{16}$/);
    expect(
      (await readFile(join(at, "fixtures", "two-voices.ogg")))
        .subarray(0, 4)
        .toString()
    ).toBe("OggS");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pruneAndVerifyBundledGit strips non-CLI bloat and broken POSIX symlinks while keeping Git, Bash, and cygpath", async () => {
  expect(EXCLUDED_BUNDLED_GIT_TAR_PATHS).toEqual(["dev", "dev/*", "etc/mtab"]);
  const dir = await mkdtemp(join(tmpdir(), "life-win-git-"));
  const touch = async (rel: string) => {
    const full = join(dir, ...rel.split("/"));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, "stub");
  };
  try {
    for (const rel of REQUIRED_BUNDLED_GIT_FILES) {
      await touch(rel);
    }
    await touch("ucrt64/share/doc/git-doc/index.html");
    await touch("ucrt64/bin/git-lfs.exe");
    await touch("ucrt64/bin/pdftotext.exe");
    await touch("usr/share/vim/vim91/defaults.vim");
    await touch("usr/bin/vim.exe");
    await touch("usr/bin/vi");
    await touch("usr/bin/perl5.42.3.exe");
    await touch("usr/bin/msys-perl5_42.dll");
    await touch("usr/lib/perl5/core_perl/strict.pm");
    await touch("cmd/gitk.exe");
    await mkdir(join(dir, "etc"), { recursive: true });
    await symlink("/proc/mounts", join(dir, "etc", "mtab"));
    await mkdir(join(dir, "dev"), { recursive: true });
    await symlink("/proc/self/fd", join(dir, "dev", "fd"));

    await pruneAndVerifyBundledGit(dir);
    for (const rel of REQUIRED_BUNDLED_GIT_FILES) {
      expect(existsSync(join(dir, ...rel.split("/")))).toBe(true);
    }
    expect(existsSync(join(dir, "ucrt64", "share", "doc"))).toBe(false);
    // Keep git-lfs.exe because Git for Windows' etc/gitconfig sets [filter "lfs"] required = true.
    expect(existsSync(join(dir, "ucrt64", "bin", "git-lfs.exe"))).toBe(true);
    expect(existsSync(join(dir, "ucrt64", "bin", "pdftotext.exe"))).toBe(false);
    expect(existsSync(join(dir, "usr", "share", "vim"))).toBe(false);
    expect(existsSync(join(dir, "usr", "bin", "vim.exe"))).toBe(false);
    expect(existsSync(join(dir, "usr", "bin", "vi"))).toBe(false);
    expect(existsSync(join(dir, "usr", "bin", "perl5.42.3.exe"))).toBe(false);
    expect(existsSync(join(dir, "usr", "bin", "msys-perl5_42.dll"))).toBe(
      false
    );
    expect(existsSync(join(dir, "usr", "lib", "perl5"))).toBe(false);
    expect(existsSync(join(dir, "cmd", "gitk.exe"))).toBe(false);
    expect(existsSync(join(dir, "dev"))).toBe(false);

    // An unexpected broken symlink fails packaging loudly.
    await symlink("/proc/does-not-exist", join(dir, "usr", "bin", "dangling"));
    await expect(pruneAndVerifyBundledGit(dir)).rejects.toThrow(
      "broken symlinks: usr/bin/dangling"
    );
    await rm(join(dir, "usr", "bin", "dangling"));

    // Removing a required binary fails packaging loudly.
    await rm(join(dir, "usr", "bin", "cygpath.exe"));
    await expect(pruneAndVerifyBundledGit(dir)).rejects.toThrow(
      "usr/bin/cygpath.exe"
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
