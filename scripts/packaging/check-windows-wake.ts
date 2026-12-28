// Exercise the installed voice server with a disposable state root and a synthetic loopback phone.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";

import { pendantOggOpus } from "../../apps/voice-server/src/cut/audio";
import { parseScriptArgs } from "../shared/script-cli";

async function checkWindowsWake(exePath: string) {
  const exe = resolve(exePath);
  const appDir = dirname(exe);
  const bundleDir = join(appDir, "resources", "voice-server");
  if (process.platform === "win32") {
    assert.deepEqual(
      readFileSync(join(appDir, "resources", "retrain-wake-model.py")),
      readFileSync(
        join(
          import.meta.dir,
          "../../apps/voice-server/scripts/retrain-wake-model.py"
        )
      )
    );
  }
  const state = mkdtempSync(join(tmpdir(), "Life wake test "));
  // Plant hostile `.env` (`IDENTITY_RECOGNITION=invalid` fails config schema if autoloaded) and
  // hostile `bunfig.toml` in cwd to prove BUN_BE_BUN=1 isolation flags ignore both.
  writeFileSync(join(state, ".env"), "IDENTITY_RECOGNITION=invalid\n");
  writeFileSync(
    join(state, "bunfig.toml"),
    'preload = ["./nonexistent-hostile-preload.js"]\n'
  );
  const proxyToken = randomUUID();
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = String(probe.port);
  void probe.stop(true);
  const base = `http://127.0.0.1:${port}`;
  const bunExe = join(appDir, "bun.exe");
  const runtimeExe = existsSync(bunExe) ? bunExe : exe;
  const child = Bun.spawn(
    [
      runtimeExe,
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(bundleDir, "index.js"),
    ],
    {
      env: {
        AUDIO_DIR: join(state, "audio"),
        BUN_BE_BUN: "1",
        DATABASE_PATH: join(state, "voice.sqlite"),
        DEVICE_TOKEN_HASH: sha256Hex(proxyToken),
        LIFE_STATE_DIR: state,
        LISTEN_HOST: "127.0.0.1",
        PORT: port,
        PUBLIC_BASE_URL: base,
        SystemRoot: process.env.SystemRoot,
        TEMP: state,
        TMP: state,
      },
      cwd: state,
      stderr: "inherit",
    }
  );
  try {
    const headers = {
      Authorization: `Bearer ${proxyToken}`,
      "Content-Type": "audio/ogg",
    };
    const url = `${base}/owner-voice/wake-seeds`;
    const status = async (): Promise<unknown> =>
      await (await fetch(url, { headers })).json();
    for (let n = 0; n < 100; n++) {
      if (child.exitCode !== null) {
        throw new Error("voice server stopped");
      }
      if (await fetch(url).catch(() => null)) {
        break;
      }
      await Bun.sleep(100);
    }
    assert.equal((await fetch(url)).status, 401);
    assert.deepEqual(await status(), { count: 0, state: "needed", target: 1 });
    const body = pendantOggOpus(
      Array.from({ length: 250 }, () => new Uint8Array([0xf8, 0xff, 0xfe])),
      5000
    );
    assert.equal(
      (await fetch(url, { body, headers, method: "POST" })).status,
      400
    );
    assert.deepEqual(await status(), { count: 0, state: "needed", target: 1 });
    const save = await fetch(url, {
      body,
      headers: { ...headers, "X-Wake-Seed-Consent": "local-retain" },
      method: "POST",
    });
    const ready = { count: 1, state: "ready", target: 1 };
    assert.deepEqual(await save.json(), ready);
    assert.deepEqual(await status(), ready);
    const pos = join(state, "wake-eval", "flywheel-clips", "train", "pos");
    const files = readdirSync(pos);
    assert.equal(files.length, 1);
    const firstFile = files[0];
    assert.ok(firstFile !== undefined);
    assert.match(firstFile, /^seed_.*\.wav$/);
    const wav = readFileSync(join(pos, firstFile));
    assert.equal(wav.readUInt32LE(24), 16_000);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.length - wav.indexOf("data") - 8, 160_000);
    if (process.platform === "win32") {
      const baseline = await fetch(`${base}/wake-model`, { headers });
      assert.equal(baseline.status, 200);
      assert.deepEqual(
        Buffer.from(await baseline.arrayBuffer()),
        readFileSync(
          join(
            import.meta.dir,
            "../../apps/voice-server/assets/lk_ship_std.onnx"
          )
        )
      );
    }
    const models = join(state, "wake-eval", "models");
    mkdirSync(models, { recursive: true });
    for (const name of ["lk_ship_std.onnx", "lk_priv_all51.onnx"]) {
      writeFileSync(join(models, name), name);
      assert.equal(
        await (await fetch(`${base}/wake-model`, { headers })).text(),
        name
      );
    }
    process.stdout.write(
      "Installed server verified consent, a five-second WAV, readback and model selection.\n"
    );
  } finally {
    child.kill();
    await child.exited;
    rmSync(state, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (import.meta.main) {
  const {
    positionals: [exe],
  } = parseScriptArgs({
    allowPositionals: true,
    usage:
      "Usage: bun scripts/packaging/check-windows-wake.ts <installed-life.exe>",
  });
  if (exe === undefined) {
    throw new Error("missing installed voice server path");
  }
  await checkWindowsWake(exe);
}
