import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readJson } from "../../core/files";
import { downloadLineOf, readSpeechRecord } from "./speech-install";
import {
  hasSpeechBundle,
  installedSpeech,
  installSpeech,
  isRecognitionInstalled,
  PARAKEET_FOLDERS,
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
        const chosen = env.LIFE_SPEECH_MODEL === "v3" ? "v3" : "ultra";
        put(join(home, "model", PARAKEET_FOLDERS[chosen], "weights"));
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
    rmSync(join(home, "model", PARAKEET_FOLDERS.v3), { recursive: true });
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
    put(join(home, "model", PARAKEET_FOLDERS.ultra, "weights"), "");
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

test("a small download is told in megabytes", () => {
  expect(downloadLineOf(12 * 1024 ** 2, 46 * 1024 ** 2)).toBe(
    "Downloading speech models… 12 of 46 MB (26%)"
  );
});

test("recognition alone installs the speaker model, and moves to and from local speech without a second environment", async () => {
  const root = mkdtempSync(join(tmpdir(), "recognition test "));
  try {
    const home = join(root, "local");
    const project = join(root, "resources", "identity");
    put(
      join(project, "version.json"),
      JSON.stringify({ build: "abcdabcdabcdabcd", runtime: "1423142314231423" })
    );
    const at = speechPaths(root, home);
    for (const file of [
      at.uv,
      at.app,
      join(project, "uv.lock"),
      join(project, "pyproject.toml"),
      join(project, "fixtures", "two-voices.ogg"),
    ]) {
      put(file);
    }
    const cache = join(home, "cache");
    const calls: string[] = [];
    const lines: string[] = [];
    let fail = "";
    const run: NonNullable<Parameters<typeof installSpeech>[3]> = (
      args,
      { env, timeout }
    ) => {
      const action = args[0] === at.uv ? "sync" : (args[2] ?? "");
      // uv fills it, and a failed install's is still there for the next try.
      put(join(cache, "wheel"));
      const isAlone = env.LIFE_SPEECH_MODE === "recognition";
      expect(isAlone).toBe(env.LIFE_SPEECH_MODEL === undefined);
      expect(timeout).toBeGreaterThan(0);
      calls.push(action);
      if (action === "sync") {
        put(at.python);
      }
      if (action === "download") {
        put(join(home, "model", "mect-b2", "weights"));
        if (!isAlone) {
          put(join(home, "model", PARAKEET_FOLDERS.ultra, "weights"));
        }
      }
      return Promise.resolve({ code: action === fail ? 1 : 0 });
    };
    let isWanted = true;
    const install = (id: string, gb = 20) =>
      installSpeech(
        id,
        (line) => {
          lines.push(line);
        },
        at,
        run,
        () => ({ bavail: gb, bsize: 1024 ** 3 }),
        () => isWanted
      );

    await expect(install("recognition", 1)).rejects.toThrow("4 GB");
    expect(readSpeechRecord(home)).toMatchObject({
      reason: "Free 4 GB on this PC and try again.",
      state: "failed",
    });
    expect(calls).toEqual([]);

    fail = "download";
    await expect(install("recognition")).rejects.toThrow("didn’t finish");
    expect(isRecognitionInstalled(at)).toBe(false);
    expect(existsSync(cache)).toBe(true);
    expect(existsSync(join(home, "install.lock"))).toBe(false);
    fail = "";
    isWanted = false;
    await expect(install("recognition")).rejects.toThrow("no longer selected");
    expect(installedSpeech("recognition", at)).toBeUndefined();
    expect(existsSync(cache)).toBe(true);
    isWanted = true;

    calls.length = 0;
    await install("recognition");
    expect(calls).toEqual(["verify"]);
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(at.python)).toBe(true);
    expect(lines).toContain("Preparing voice recognition…");
    expect(readSpeechRecord(home)).toBeUndefined();
    expect(installedSpeech("recognition", at)?.env).toMatchObject({
      HF_HUB_OFFLINE: "1",
      LIFE_SPEECH_MODE: "recognition",
    });
    // Recognizing is not transcribing: nothing here offers local transcription.
    expect(readSpeechModel(at)).toBeUndefined();
    expect(installedSpeech("full", at)).toBeUndefined();

    calls.length = 0;
    await install("ultra");
    expect(calls).toEqual(["sync", "download", "verify"]);
    expect(existsSync(cache)).toBe(false);
    expect(installedSpeech("full", at)?.env.LIFE_SPEECH_MODEL).toBe("ultra");

    // Back on the cloud: a Parakeet's install holds the same speaker model, with nothing to download.
    rmSync(at.recognition);
    calls.length = 0;
    expect(isRecognitionInstalled(at)).toBe(true);
    put(join(cache, "wheel"));
    await install("recognition", 0);
    expect(calls).toEqual([]);
    expect(existsSync(cache)).toBe(false);
    expect(installedSpeech("recognition", at)?.env).not.toHaveProperty(
      "LIFE_SPEECH_MODEL"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upgrading ultra to a new pinned revision ignores old weights for progress, excludes them from active.json, and removes them after activation", async () => {
  const root = mkdtempSync(join(tmpdir(), "speech upgrade "));
  try {
    const home = join(root, "local");
    const project = join(root, "resources", "identity");
    put(
      join(project, "version.json"),
      JSON.stringify({ build: "1111222233334444", runtime: "1423142314231423" })
    );
    const at = speechPaths(root, home);
    for (const file of [
      at.uv,
      at.app,
      join(project, "uv.lock"),
      join(project, "pyproject.toml"),
      join(project, "fixtures", "two-voices.ogg"),
    ]) {
      put(file);
    }
    put(at.python);
    // Simulate a previous FP32 ultra install still sitting on disk with 1 MB dummy weights.
    const oldFolder = "parakeet-ultra-99b09f030a5a6efeaa13cf2cf54592100ce2c3f1";
    put(
      join(home, "model", oldFolder, "encoder-model.onnx.data"),
      "x".repeat(1024 * 1024)
    );
    put(join(home, "model", "mect-b2", "weights"), "shared");

    const calls: string[] = [];
    const lines: string[] = [];
    const run: NonNullable<Parameters<typeof installSpeech>[3]> = (args) => {
      const action = args[0] === at.uv ? "sync" : (args[2] ?? "");
      calls.push(action);
      if (action === "download") {
        put(
          join(
            home,
            "model",
            PARAKEET_FOLDERS.ultra,
            "encoder-model.int8.onnx"
          ),
          "new"
        );
      }
      return Promise.resolve({ code: 0 });
    };

    await installSpeech(
      "ultra",
      (line) => {
        lines.push(line);
      },
      at,
      run,
      () => ({ bavail: 20, bsize: 1024 ** 3 }),
      () => true
    );

    // Must not mistake the old revision folder as cached; must download + verify the new revision.
    expect(calls).toEqual(["sync", "download", "verify"]);
    // Progress before download completes must not count the 1 MB old revision folder.
    expect(lines.some((line) => line.includes("0.0 of"))).toBe(true);
    // Old revision folder is reclaimed after active.json is written, and absent from active.json.
    expect(existsSync(join(home, "model", oldFolder))).toBe(false);
    expect(existsSync(join(home, "model", PARAKEET_FOLDERS.ultra))).toBe(true);
    const receipt = readJson<{ files?: [string, number][] }>(at.active);
    expect(receipt?.files?.some(([name]) => name.includes(oldFolder))).toBe(
      false
    );
    expect(
      receipt?.files?.some(([name]) => name.startsWith(PARAKEET_FOLDERS.ultra))
    ).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("PARAKEET_FOLDERS stays in sync with apps/voice-identity/state.py PARAKEET_ONNX pins", () => {
  const statePy = readFileSync(
    join(import.meta.dir, "../../../../voice-identity/state.py"),
    "utf8"
  );
  for (const [choice, folder] of Object.entries(PARAKEET_FOLDERS)) {
    const rev = folder.replace(`parakeet-${choice}-`, "");
    expect(statePy).toContain(`"${choice}":`);
    expect(statePy).toContain(`"${rev}"`);
  }
});
