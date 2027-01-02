import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { execOk, untilAnswers } from "@life/server/src/core/proc";
import { z } from "zod";

import { buildServer } from "./build-server";

const TOKEN = "host-test-token";
const LIFE_TOKEN = "life-read-token";
// What the export holds once the Omi's block has closed: the archive, the pages batch and the block
// its one speech fragment became (the fragment's own file is deleted when the block closes).
const EXPORTED = [
  /^archive\.sqlite$/u,
  /^audio\/blocks\/omi-pendant\/\d+-[0-9a-f]{64}\.ogg$/u,
  /^audio\/pages\/omi-pendant\/0-[0-9a-f]{64}\.bin$/u,
];
const CLOSE_WAIT_MS = 20_000;
const CLOSE_POLL_MS = 100;
const byPath = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

// The files under `dir`, as paths relative to it with `/`, sorted.
const filesIn = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll("\\", "/")
    )
    .sort(byPath);

test("bundled voice-server runs via compiled helper (BUN_BE_BUN=1) isolated from hostile cwd, exercises all 3 workers, and restores the archive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-host-"));
  try {
    const bundleDir = join(dir, "voice-server");
    const hostileCwd = join(dir, "hostile-cwd");
    await mkdir(hostileCwd, { recursive: true });
    // Plant hostile `.env` (`IDENTITY_RECOGNITION=invalid` fails loadConfig schema if ever autoloaded) and
    // hostile `bunfig.toml` (broken preload) in cwd to prove isolation flags neutralize both.
    await Promise.all([
      writeFile(join(hostileCwd, ".env"), "IDENTITY_RECOGNITION=invalid\n"),
      writeFile(
        join(hostileCwd, "bunfig.toml"),
        'preload = ["./missing-hostile-preload.js"]\n'
      ),
      writeFile(join(dir, "standin-life.ts"), 'console.log("standin");\n'),
    ]);
    const compiledHelper = join(
      dir,
      process.platform === "win32" ? "life.exe" : "life"
    );
    const [entry, records] = await Promise.all([
      buildServer(bundleDir),
      Bun.file(
        join(import.meta.dir, "../../../fixtures/pages/omi.bin")
      ).bytes(),
      execOk([
        "bun",
        "build",
        "--compile",
        join(dir, "standin-life.ts"),
        "--outfile",
        compiledHelper,
      ]),
    ]);
    const launchArgs = (extra: string[] = []) => [
      compiledHelper,
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      entry,
      ...extra,
    ];
    const port = 40_000 + Math.floor(Math.random() * 10_000);
    // Negative proof: without `--no-env-file`, the planted `IDENTITY_RECOGNITION=invalid` in cwd `.env` fails config validation.
    const unisolated = Bun.spawnSync(
      [compiledHelper, `--config=${join(bundleDir, "bunfig.toml")}`, entry],
      {
        cwd: hostileCwd,
        env: {
          AUDIO_DIR: join(dir, "audio"),
          BUN_BE_BUN: "1",
          DATABASE_PATH: join(dir, "archive.sqlite"),
          DEVICE_TOKEN_HASH: sha256Hex(TOKEN),
          PORT: String(port),
          PUBLIC_BASE_URL: "https://mac.example.test",
        },
        stderr: "pipe",
        stdout: "pipe",
        timeout: 15_000,
      }
    );
    expect(unisolated.exitCode).not.toBe(0);
    expect(unisolated.stderr.toString("utf-8")).toContain(
      "IDENTITY_RECOGNITION"
    );

    const server = Bun.spawn(launchArgs(), {
      cwd: hostileCwd,
      env: {
        AUDIO_DIR: join(dir, "audio"),
        BUN_BE_BUN: "1",
        DATABASE_PATH: join(dir, "archive.sqlite"),
        DEVICE_TOKEN_HASH: sha256Hex(TOKEN),
        LIFE_TOKEN_HASH: sha256Hex(LIFE_TOKEN),
        PORT: String(port),
        PUBLIC_BASE_URL: "https://mac.example.test",
      },
      stderr: "inherit",
      stdout: "ignore",
    });
    try {
      // A loaded Mac starts the bundled server via the compiled helper and runs its pass late.
      await untilAnswers(
        async () =>
          (await fetch(`http://127.0.0.1:${port}/health`)).ok || undefined,
        "the bundled voice server",
        20_000,
        100
      );
      // Verify bundled static web UI routes (`voice-page.ts` file assets from hostile cwd) and `voice-map-worker.js` (`/naming-queue`, `/speakers/map`).
      const [voicesPage, cloudJs, pageJs, plotlyJs, namingQueue, speakerMap] =
        await Promise.all([
          fetch(`http://127.0.0.1:${port}/voices`),
          fetch(`http://127.0.0.1:${port}/voices/cloud.js`),
          fetch(`http://127.0.0.1:${port}/voices/page.js`),
          fetch(`http://127.0.0.1:${port}/voices/plotly-4.0.0.min.js`),
          fetch(`http://127.0.0.1:${port}/naming-queue`, {
            headers: { Authorization: `Bearer ${LIFE_TOKEN}` },
          }),
          fetch(`http://127.0.0.1:${port}/speakers/map`, {
            headers: { Authorization: `Bearer ${TOKEN}` },
          }),
        ]);
      expect(voicesPage.status).toBe(200);
      expect(await voicesPage.text()).toMatch(/<!doctype html>/iu);
      expect(cloudJs.status).toBe(200);
      expect(pageJs.status).toBe(200);
      expect(plotlyJs.status).toBe(200);
      expect(namingQueue.status).toBe(200);
      expect([200, 202]).toContain(speakerMap.status);

      // It labels an Omi's pages itself: Opus and Silero ONNX on WASM run in `thin-phone/vad-worker.js` from `assets/`.
      const form = new FormData();
      form.append("pages", new File([records], "pages.bin"));
      form.append(
        "metadata",
        JSON.stringify({
          codec: "omi",
          pages: Array.from({ length: records.length / 444 }, (_, index) => ({
            index,
            length: 444,
          })),
          sha256: sha256Hex(records),
        })
      );
      const auth = { Authorization: `Bearer ${TOKEN}` };
      const put = await fetch(
        `http://127.0.0.1:${port}/sources/omi-pendant/pages/0`,
        { body: form, headers: auth, method: "PUT" }
      );
      expect(put.status).toBe(200);
      const labeled = await untilAnswers(
        async () => {
          const state = z
            .object({ labeledUntil: z.string().nullable() })
            .parse(
              await fetch(
                `http://127.0.0.1:${port}/sources/omi-pendant/ingest`,
                { headers: auth }
              ).then((r) => r.json())
            );
          return state.labeledUntil ?? undefined;
        },
        "the labeling pass",
        20_000,
        100
      );
      expect(labeled).toBe("2026-10-12T10:01:13.480Z");
      // The cutter closes the block in its own pass: it writes the block, admits its job, then deletes
      // the fragment. An export during that pass would hold both (`exportArchive` copies every file).
      const audio = await untilAnswers(
        async () => {
          const files = await filesIn(join(dir, "audio"));
          const isClosed =
            files.some((f) => f.startsWith("blocks/")) &&
            files.every(
              (f) => !(f.startsWith("fragments/") || f.endsWith(".part"))
            );
          return isClosed ? files : undefined;
        },
        "the block's close",
        CLOSE_WAIT_MS,
        CLOSE_POLL_MS
      );
      // Its export/import run through the same compiled helper (`archive-copy-worker.js`) from the hostile cwd.
      const run = (args: string[], at: string): Promise<string> =>
        execOk(launchArgs(args), {
          cwd: hostileCwd,
          env: {
            AUDIO_DIR: join(dir, at, "audio"),
            BUN_BE_BUN: "1",
            DATABASE_PATH: join(dir, at, "archive.sqlite"),
          },
        });
      const exported = await run(["export", join(dir, "export")], "");
      expect(JSON.parse(exported)).toMatchObject({
        ok: true,
      });
      const manifest = z
        .object({ files: z.record(z.string(), z.unknown()) })
        .parse(await Bun.file(join(dir, "export", "manifest.json")).json());
      const exportedFiles = Object.keys(manifest.files).sort(byPath);
      expect(exportedFiles).toHaveLength(EXPORTED.length);
      for (const [index, pattern] of EXPORTED.entries()) {
        expect(exportedFiles[index]).toMatch(pattern);
      }
      // Exactly the server's audio, which nothing changed meanwhile.
      expect(exportedFiles.filter((f) => f.startsWith("audio/"))).toStrictEqual(
        audio.map((f) => `audio/${f}`)
      );
      const imported = await run(["import", join(dir, "export")], "copy");
      expect(JSON.parse(imported)).toMatchObject({
        files: EXPORTED.length,
        ok: true,
      });
    } finally {
      server.kill();
      await server.exited;
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 60_000);
