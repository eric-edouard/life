import { expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  canRecognize,
  isCapable,
  speechModeOf,
} from "../platform/computer-facts";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { keepRunning, MAC_JOBS, plistOf } from "../platform/launchd-mac";
import type { SpeechServiceRecord } from "../platform/speech-install";
import {
  readSpeechRecord,
  recordInstallFailed,
  recordInstalling,
  recordStarting,
} from "../platform/speech-install";
import {
  FREE_GB,
  FULL_BYTES,
  hasInstalledSpeechModels,
  installSpeechOnMac,
  speechInstallStampOf,
} from "./speech-install-mac";
import type { VoiceInputs } from "./voice";
import {
  isSpeechModelAllowed,
  serverEnvOf,
  VOICE_LAUNCHES,
  voiceRun,
  voiceStart,
} from "./voice";
import {
  recognitionOfRecord,
  retryFailedSpeech,
  voiceRecognitionOf,
} from "./voice-recognition";

const withHome = async (run: (home: string) => Promise<void> | void) => {
  const home = mkdtempSync(join(tmpdir(), "recognition-"));
  try {
    await run(home);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

test("a Mac too small to transcribe can still recognize a voice", () => {
  const small = { chip: "Apple M1", gigabytes: 8, macosMajor: 15 };
  expect([isCapable(small), canRecognize(small)]).toEqual([false, true]);
  expect(canRecognize({ chip: "Intel", macosMajor: 15 })).toBe(false);
  expect(canRecognize({ chip: "Apple M1", macosMajor: 13 })).toBe(false);
});

test("the speech service's mode follows the computer and his choice, both ways", () => {
  const mode = (
    capable: boolean,
    windows: boolean,
    transcriber?: string,
    speakers = true
  ) =>
    speechModeOf({
      capable,
      hearsDictation: hostPlatformFor(windows).hearsDictation,
      recognizes: true,
      speakers,
      transcriber,
    });
  expect([
    mode(true, false, "local"),
    mode(true, false, "mai"),
    mode(true, true, "local"),
    mode(true, true, "mai"),
    mode(false, true, "mai"),
    mode(false, false, "mai"),
    mode(false, true, "local"),
    mode(false, false),
    mode(false, false, "mai", false),
    mode(true, false, "local", false),
    speechModeOf({
      capable: true,
      hearsDictation: false,
      recognizes: true,
      speakers: true,
      transcriber: "mai",
    }),
  ]).toEqual([
    "full",
    "full",
    "full",
    "full",
    "recognition",
    "recognition",
    undefined,
    undefined,
    undefined,
    "full",
    "recognition",
  ]);
});

const recognitionInputs = (support: string, windows: boolean): VoiceInputs => ({
  at: { helpers: "", resources: "", serverEnv: "", support },
  backups: false,
  build: "",
  capable: false,
  extra: {},
  openRouterKey: "test-key",
  publicUrl: "",
  recognizes: true,
  secrets: {},
  speakers: true,
  transcriber: "mai",
  windows,
});

test("what recognition is doing reads as one state", async () => {
  await withHome(async (home) => {
    const inputs = recognitionInputs(home, true);
    const read = (o: Partial<VoiceInputs>, isAnswering = false) =>
      voiceRecognitionOf(
        { ...inputs, ...o },
        {
          isAnswering: () => Promise.resolve(isAnswering),
        }
      );
    expect(await read({}, true)).toEqual({
      mode: "recognition",
      state: "ready",
    });
    expect(await read({})).toEqual({
      mode: "recognition",
      line: "Preparing voice recognition…",
      state: "downloading",
    });
    expect(await read({ speakers: false }, true)).toEqual({ state: "off" });
    expect(await read({ recognizes: false })).toBeNull();
    expect(await read({ openRouterKey: undefined })).toBeNull();
    expect(await read({ transcriber: "local", windows: false })).toBeNull();
    const notInstalled = {
      reason: "Local speech isn’t installed.",
      state: "failed",
    } as const;
    expect(await read({ transcriber: "local" })).toEqual(notInstalled);
    expect(await read({ transcriber: "hybrid" })).toEqual(notInstalled);
    // Recognition ran for the cloud before he chose local speech: its old start says nothing of that.
    expect(
      await voiceRecognitionOf(
        { ...inputs, transcriber: "local" },
        {
          now: 100 * MIN,
          record: { at: 0, startedAt: 0, starts: 1, state: "starting" },
        }
      )
    ).toEqual(notInstalled);
  });
  const now = 100 * MIN;
  const of = (record: SpeechServiceRecord) => recognitionOfRecord(record, now);
  const line = "Downloading speech models… 12 of 46 MB (26%)";
  expect(of({ at: now, line, state: "installing" })).toEqual({
    line,
    percent: 26,
    state: "downloading",
  });
  expect(of({ at: now - 2 * MIN, line, state: "installing" }).state).toBe(
    "failed"
  );
  expect(of({ at: now, reason: "No connection", state: "failed" })).toEqual({
    reason: "No connection",
    state: "failed",
  });
  const starting = { startedAt: now - MIN, state: "starting" } as const;
  expect(of({ ...starting, at: now, starts: 1 }).state).toBe("downloading");
  expect(of({ ...starting, at: now, starts: 3 }).state).toBe("failed");
  expect(of({ ...starting, at: now - 6 * MIN, starts: 1 }).state).toBe(
    "failed"
  );
});

test("close starts are counted, through an install between two of them", async () => {
  await withHome((home) => {
    recordStarting(home);
    recordInstalling(home, "Preparing local speech…");
    recordStarting(home);
    expect(readSpeechRecord(home)).toMatchObject({
      starts: 2,
      state: "starting",
    });
  });
});

test("the Mac's install tells its progress, and a failure stays readable before the next try", async () => {
  await withHome(async (home) => {
    const of = {
      env: {},
      home,
      isFull: false,
      project: "/app/identity",
      python: join(home, "venv", "bin", "python3"),
      uv: "/app/uv",
    };
    const ran: string[] = [];
    const seen: (SpeechServiceRecord | undefined)[] = [];
    const waits: number[] = [];
    const o = {
      every: 5,
      freeBytes: () => 10 * 1024 ** 3,
      run: async (args: string[], { timeout }: { timeout: number }) => {
        expect(timeout).toBeGreaterThan(0);
        ran.push(args.at(-1) ?? "");
        await Bun.sleep(25);
        seen.push(readSpeechRecord(home));
        return { code: 0 };
      },
      wait: (ms: number) => {
        waits.push(ms);
        return Promise.resolve();
      },
    };
    await installSpeechOnMac(of, o);
    expect(ran).toEqual(["/app/identity", "download"]);
    expect(seen).toMatchObject([
      { line: "Preparing local speech…", state: "installing" },
      { line: "Downloading speech models… 0 of 44 MB (0%)" },
    ]);
    expect(waits).toEqual([]);

    const failing = { ...o, run: () => Promise.resolve({ code: 1 }) };
    const fail = async () => {
      await expect(installSpeechOnMac(of, failing)).rejects.toThrow(
        "speech software"
      );
    };
    for (let i = 0; i < 8; i++) {
      await fail();
    }
    expect(waits.map((ms) => ms / MIN)).toEqual([
      5, 10, 20, 40, 80, 160, 320, 360,
    ]);
    // Installed, so it starts: the next failure is a first one again.
    recordStarting(home);
    await fail();
    expect(waits.at(-1)).toBe(5 * MIN);
    expect(readSpeechRecord(home)).toMatchObject({ state: "failed" });

    ran.length = 0;
    await expect(
      installSpeechOnMac(of, { ...o, freeBytes: () => 1024 ** 3 })
    ).rejects.toThrow("Free 3 GB");
    expect(waits.at(-1)).toBe(MIN);
    // Only the space was missing: the next real failure is the second, not the third.
    await fail();
    expect(waits.at(-1)).toBe(10 * MIN);
    expect(ran).toEqual([]);
    expect(existsSync(join(home, "state.json"))).toBe(true);
  });
});

test("speech-models-consent: fresh Mac requires consent, existing installed Mac proceeds without asking, consented Mac proceeds", async () => {
  const support = mkdtempSync(join(tmpdir(), "life-speech-consent-"));
  try {
    const resources = join(support, "resources");
    const project = join(resources, "identity");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "uv.lock"), "lock-v1");
    writeFileSync(join(project, "pyproject.toml"), "pyproject-v1");
    writeFileSync(join(project, "state.py"), "state-v1");
    const at = {
      helpers: "/h",
      resources,
      serverEnv: join(support, "server.env"),
      support,
    };
    const base: VoiceInputs = {
      at,
      backups: false,
      build: "test",
      capable: true,
      extra: {},
      publicUrl: "http://127.0.0.1:47613",
      recognizes: true,
      secrets: { identitySecret: "sec" },
      speakers: true,
      windows: false,
    };
    expect(isSpeechModelAllowed(base, "full")).toBe(false);
    expect(VOICE_LAUNCHES.identity(base)).toBe(
      "speech models require owner consent"
    );
    expect(serverEnvOf(base).IDENTITY_URL).toBeUndefined();
    expect(await voiceRun("identity", at, () => Promise.resolve(base))).toEqual(
      {
        reason: "speech models require owner consent",
        state: "refused",
      }
    );
    expect(
      await voiceRecognitionOf(base, {
        isAnswering: () => Promise.resolve(false),
      })
    ).toEqual({
      downloadBytes: FULL_BYTES,
      mode: "full",
      requiredFreeGb: FREE_GB.full,
      state: "needs_consent",
    });
    // Capable Mac with speaker recognition off still needs consent for local transcription, and surfaces ready after consent.
    expect(
      await voiceRecognitionOf(
        { ...base, speakers: false },
        { isAnswering: () => Promise.resolve(false) }
      )
    ).toEqual({
      downloadBytes: FULL_BYTES,
      mode: "full",
      requiredFreeGb: FREE_GB.full,
      state: "needs_consent",
    });
    expect(
      await voiceRecognitionOf(
        { ...base, speakers: false, speechModelsConsent: true },
        { isAnswering: () => Promise.resolve(true) }
      )
    ).toEqual({ mode: "full", state: "ready" });
    expect(
      await voiceRecognitionOf(
        { ...base, speakers: false, speechModelsConsent: true },
        { isAnswering: () => Promise.resolve(false) }
      )
    ).toMatchObject({ mode: "full", state: "downloading" });

    const consented = { ...base, speechModelsConsent: true };
    expect(isSpeechModelAllowed(consented, "full")).toBe(true);
    expect(typeof VOICE_LAUNCHES.identity(consented)).toBe("object");
    expect(serverEnvOf(consented).IDENTITY_URL).toBeDefined();

    const home = join(support, "identity");
    const python = join(home, "venv", "bin", "python3");
    mkdirSync(join(home, "venv", "bin"), { recursive: true });
    writeFileSync(python, "");
    mkdirSync(join(home, "model", "parakeet"), { recursive: true });
    expect(hasInstalledSpeechModels(home, true)).toBe(true);
    expect(isSpeechModelAllowed(base, "full")).toBe(true);
    expect(typeof VOICE_LAUNCHES.identity(base)).toBe("object");
    expect(serverEnvOf(base).IDENTITY_URL).toBeDefined();

    const installSpec = {
      env: {},
      home,
      isFull: true,
      project,
      python,
      uv: "/h/uv",
    };
    const stampPath = join(home, "speech-install.stamp");
    const installOpts = (
      run: (args: string[]) => Promise<{ code: number }>
    ) => ({
      every: 5,
      freeBytes: () => 10 * 1024 ** 3,
      run,
      wait: () => Promise.resolve(),
    });

    // Interrupted download (models exist on disk, no receipt): install still runs; failed download writes no stamp.
    let ranCommands = 0;
    await expect(
      installSpeechOnMac(
        installSpec,
        installOpts((args) => {
          ranCommands += 1;
          return Promise.resolve({ code: args.at(-1) === "download" ? 1 : 0 });
        })
      )
    ).rejects.toThrow("download");
    expect(ranCommands).toBe(2);
    expect(existsSync(stampPath)).toBe(false);

    // Completing both uv sync and app.py download writes the digest-keyed stamp.
    ranCommands = 0;
    await installSpeechOnMac(
      installSpec,
      installOpts(() => {
        ranCommands += 1;
        return Promise.resolve({ code: 0 });
      })
    );
    expect(ranCommands).toBe(2);
    expect(existsSync(stampPath)).toBe(true);
    const firstStamp = speechInstallStampOf(project, true);
    expect(firstStamp).toBeDefined();

    // Matching receipt + installed models: installSpeechOnMac skips network uv sync / app.py download.
    ranCommands = 0;
    await installSpeechOnMac(
      installSpec,
      installOpts(() => {
        ranCommands += 1;
        return Promise.resolve({ code: 0 });
      })
    );
    expect(ranCommands).toBe(0);

    // Changed uv.lock digest invalidates the receipt and re-runs install.
    writeFileSync(join(project, "uv.lock"), "lock-v2");
    expect(speechInstallStampOf(project, true)).not.toBe(firstStamp);
    ranCommands = 0;
    await installSpeechOnMac(
      installSpec,
      installOpts(() => {
        ranCommands += 1;
        return Promise.resolve({ code: 0 });
      })
    );
    expect(ranCommands).toBe(2);

    // Changed state.py digest invalidates the receipt and re-runs install.
    writeFileSync(join(project, "state.py"), "state-v2");
    ranCommands = 0;
    await installSpeechOnMac(
      installSpec,
      installOpts(() => {
        ranCommands += 1;
        return Promise.resolve({ code: 0 });
      })
    );
    expect(ranCommands).toBe(2);

    // Runtime voiceRun("identity") skips install on matching receipt and starts strictly offline with isolated HF env.
    let childEnv: Record<string, string> | undefined;
    const runChild = spyOn(hostPlatform, "runChild").mockImplementation(
      (_binary, _args, env) => {
        childEnv = env;
        return Promise.resolve(0);
      }
    );
    try {
      const result = await voiceRun("identity", at, () =>
        Promise.resolve(base)
      );
      expect(result).toEqual({ code: 0, state: "exited" });
      expect(childEnv).toMatchObject({
        DO_NOT_TRACK: "1",
        HF_DATASETS_OFFLINE: "1",
        HF_HOME: join(home, "hf"),
        HF_HUB_DISABLE_IMPLICIT_TOKEN: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        HF_HUB_OFFLINE: "1",
        PYTHONNOUSERSITE: "1",
        TRANSFORMERS_OFFLINE: "1",
        UV_NO_CONFIG: "1",
      });
    } finally {
      runChild.mockRestore();
    }
  } finally {
    rmSync(support, { force: true, recursive: true });
  }
});

test("Try again starts a failed speech service over once, and leaves every other one alone", async () => {
  await withHome(async (support) => {
    const home = join(support, "identity");
    const inputs = {
      ...recognitionInputs(support, false),
      speechModelsConsent: true,
    };
    let reloads = 0;
    const reload = () => {
      reloads += 1;
      return Promise.resolve();
    };
    const offline = { isAnswering: () => Promise.resolve(false), isOwn: true };
    const tap = (o: Partial<VoiceInputs> = {}) =>
      retryFailedSpeech({ ...inputs, ...o }, reload, offline);
    expect(await tap()).toBe(false);
    recordInstallFailed(home, "The speech download didn’t finish.");
    expect(await tap({ recognizes: false })).toBe(false);
    expect(await tap({ speakers: false })).toBe(false);
    expect(await tap({ speechModelsConsent: false })).toBe(false);
    expect(
      await retryFailedSpeech(inputs, reload, { ...offline, isOwn: false })
    ).toBe(false);
    expect(
      await retryFailedSpeech(inputs, reload, {
        ...offline,
        isAnswering: () => Promise.resolve(true),
      })
    ).toBe(false);
    expect(reloads).toBe(0);
    const failed = () => Promise.reject(new Error("bootstrap failed"));
    await expect(retryFailedSpeech(inputs, failed, offline)).rejects.toThrow(
      "bootstrap failed"
    );
    expect(readSpeechRecord(home)?.state).toBe("failed");
    expect(await tap()).toBe(true);
    expect(await tap()).toBe(false);
    expect(reloads).toBe(1);
    expect(readSpeechRecord(home)).toMatchObject({
      failures: 1,
      state: "installing",
    });
    recordInstallFailed(home, "No connection");
    expect(
      await retryFailedSpeech(inputs, reload, {
        ...offline,
        isAnswering: () => {
          recordInstalling(home, "Downloading…");
          return Promise.resolve(false);
        },
      })
    ).toBe(false);
    expect(reloads).toBe(1);
    recordInstallFailed(home, "No connection");
    await retryFailedSpeech(
      inputs,
      () => {
        recordStarting(home);
        return Promise.resolve();
      },
      offline
    );
    expect(readSpeechRecord(home)?.state).toBe("starting");
  });
});

test("Try again while a start is past identity still reloads only speech after a slow stop", async () => {
  await withHome(async (support) => {
    const at = { helpers: "", resources: "", serverEnv: "", support };
    const home = join(support, "identity");
    const before = readSettings();
    const spies = [
      spyOn(hostPlatform, "isCapableHere").mockReturnValue(true),
      spyOn(hostPlatform, "canRecognizeHere").mockReturnValue(true),
      spyOn(MAC_JOBS, "isKeptAs").mockResolvedValue(true),
    ];
    const calls: string[] = [];
    const retries: ReturnType<typeof voiceStart>[] = [];
    const ops = {
      keep: (job: string, dir: string, args: string[]) =>
        keepRunning(job, dir, args, {
          exec: (cmd) => {
            calls.push(job, cmd[1] ?? "");
            return Promise.reject(new Error("stop timed out"));
          },
          execOk: (cmd) => {
            calls.push(cmd[1] ?? "");
            return Promise.resolve("");
          },
        }),
      loaded: () => Promise.resolve(true),
      stop: (job: string) => {
        if (job === "voice-identity") throw new Error("unprotected stop");
        return Promise.resolve();
      },
    };
    try {
      setSettings({
        search: { semanticModel: false },
        voice: { speechModelsConsent: true, transcriber: "local" },
      });
      recordInstallFailed(home, "No connection");
      const first = await voiceStart(at, {
        ...ops,
        stop: async (job) => {
          await ops.stop(job);
          if (job !== "voice-embedder") return;
          retries.push(
            voiceStart(at, {
              ...ops,
              retryFailedSpeech: (inputs, reload) =>
                retryFailedSpeech(inputs, reload, {
                  isAnswering: () => Promise.resolve(false),
                  isOwn: true,
                }),
            })
          );
        },
      });
      expect(first.identity).toBe("running");
      expect((await retries[0])?.identity).toBe("restarted");
      expect(calls).toEqual([
        "voice-identity",
        "bootout",
        "enable",
        "bootstrap",
      ]);
      expect(readSpeechRecord(home)?.state).toBe("installing");
    } finally {
      for (const spy of spies) spy.mockRestore();
      writeSettings(SETTINGS, before);
      rmSync(plistOf("voice-identity", "", []).path, { force: true });
    }
  });
});
