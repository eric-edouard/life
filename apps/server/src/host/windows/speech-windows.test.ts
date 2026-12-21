import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  downloadLineOf,
  hasSpeechBundle,
  installSpeech,
  readSpeechModel,
  speechPaths,
  speechToRecheck,
} from "./speech-windows";

const put = (path: string, content = "test") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

test("offline model switching validates the new files, preserves the last working model and never uses an account", async () => {
  const root = mkdtempSync(join(tmpdir(), "speech test "));
  try {
    const home = join(root, "local");
    const project = join(root, "resources", "identity");
    put(
      join(project, "version.json"),
      JSON.stringify({
        build: "abcdabcdabcdabcd",
        runtime: "1423142314231423",
      })
    );
    const at = speechPaths(root, home);
    expect(hasSpeechBundle(at)).toBe(false);
    for (const file of [
      at.uv,
      at.app,
      join(project, "uv.lock"),
      join(project, "pyproject.toml"),
      join(project, "fixtures", "two-voices.ogg"),
    ]) {
      put(file);
    }
    expect(hasSpeechBundle(at)).toBe(true);
    const calls: string[] = [];
    let fail = "";
    const run: NonNullable<Parameters<typeof installSpeech>[3]> = (
      args,
      { env }
    ) => {
      const action = args[0] === at.uv ? "sync" : (args[2] ?? "");
      calls.push(action);
      expect(env).not.toHaveProperty("OPENROUTER_API_KEY");
      expect(env).not.toHaveProperty("HF_TOKEN");
      expect(env.HF_HUB_OFFLINE).toBe(action === "verify" ? "1" : undefined);
      if (action === "sync") {
        put(at.python);
      }
      if (action.startsWith("download")) {
        put(
          join(
            home,
            "model",
            `parakeet-${env.LIFE_SPEECH_MODEL}-pin`,
            "weights"
          )
        );
      }
      return Promise.resolve({ code: action === fail ? 1 : 0 });
    };
    let local = true;
    const install = (id: string, gb = 20) =>
      installSpeech(
        id,
        () => undefined,
        at,
        run,
        () => ({ bavail: gb, bsize: 1024 ** 3 }),
        () => local
      );
    await expect(install("other")).rejects.toThrow("no matching");
    await expect(install("ultra", 1)).rejects.toThrow("12 GB");
    expect(calls).toEqual([]);
    await install("ultra");
    expect(calls).toEqual(["sync", "download", "verify"]);
    expect(readSpeechModel(at)).toBe("ultra");
    await install("ultra", 0);
    expect(calls).toHaveLength(3);
    fail = "download-parakeet";
    await expect(install("v3")).rejects.toThrow("download");
    expect(readSpeechModel(at)).toBe("ultra");
    fail = "verify";
    await expect(install("v3")).rejects.toThrow("verify");
    expect(readSpeechModel(at)).toBe("ultra");
    fail = "";
    local = false;
    await expect(install("v3")).rejects.toThrow("no longer selected");
    expect(readSpeechModel(at)).toBe("ultra");
    local = true;
    const previousCalls = calls.length;
    await install("v3", 1);
    expect(readSpeechModel(at)).toBe("v3");
    await install("ultra", 1);
    expect(calls.slice(previousCalls)).toEqual(["verify", "verify"]);
    rmSync(join(home, "model", "parakeet-v3-pin"), { recursive: true });
    expect(readSpeechModel(at)).toBe("ultra");
    put(
      join(project, "version.json"),
      JSON.stringify({
        build: "aaaabbbbccccdddd",
        runtime: "1423142314231423",
      })
    );
    const updated = speechPaths(root, home);
    expect(updated.venv).toBe(at.venv);
    expect(readSpeechModel(updated)).toBeUndefined();
    expect(speechToRecheck(updated)).toBe("ultra");
    put(join(home, "venv-bbbbbbbbbbbbbbbb", "pyvenv.cfg"));
    put(join(home, "venv-keep", "pyvenv.cfg"));
    calls.length = 0;
    await installSpeech(
      "ultra",
      () => undefined,
      updated,
      run,
      () => {
        throw new Error("offline recheck must not require free space");
      },
      () => true
    );
    expect(calls).toEqual(["verify"]);
    expect(readSpeechModel(updated)).toBe("ultra");
    expect(speechToRecheck(updated)).toBeUndefined();
    expect(existsSync(join(home, "venv-bbbbbbbbbbbbbbbb"))).toBe(false);
    expect(existsSync(join(home, "venv-keep", "pyvenv.cfg"))).toBe(true);
    put(join(home, "model", "parakeet-ultra-pin", "weights"), "");
    expect(readSpeechModel(updated)).toBeUndefined();
    calls.length = 0;
    await installSpeech(
      "ultra",
      () => undefined,
      updated,
      run,
      () => ({ bavail: 20, bsize: 1024 ** 3 }),
      () => true
    );
    expect(calls).toEqual(["sync", "download", "verify"]);
    expect(readSpeechModel(updated)).toBe("ultra");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup hears the speech download's share", () => {
  expect(downloadLineOf(1.2 * 1024 ** 3, 2.6 * 1024 ** 3)).toBe(
    "Downloading speech models… 1.2 of 2.6 GB (46%)"
  );
  // A download never reads 100% before it has ended and been checked.
  expect(downloadLineOf(3e9, 3e9)).toEndWith("(99%)");
});
