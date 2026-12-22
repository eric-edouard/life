import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import {
  canRecognize,
  isCapable,
  speechModeOf,
} from "../platform/computer-facts";
import type { SpeechServiceRecord } from "../platform/speech-install";
import {
  readSpeechRecord,
  recordInstalling,
  recordStarting,
} from "../platform/speech-install";
import { installSpeechOnMac } from "./speech-install-mac";
import type { VoiceInputs } from "./voice";
import { recognitionOfRecord, voiceRecognitionOf } from "./voice-recognition";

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
    speechModeOf({ capable, recognizes: true, speakers, transcriber, windows });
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
  ]).toEqual([
    "full",
    "full",
    "full",
    "recognition",
    "recognition",
    "recognition",
    undefined,
    undefined,
    undefined,
    "full",
  ]);
});

test("what recognition is doing reads as one state", async () => {
  await withHome(async (home) => {
    const v = (o: Partial<VoiceInputs> = {}): VoiceInputs => ({
      at: { helpers: "", resources: "", serverEnv: "", support: home },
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
      windows: true,
      ...o,
    });
    const read = (o: Partial<VoiceInputs>, isAnswering = false) =>
      voiceRecognitionOf(v(o), {
        isAnswering: () => Promise.resolve(isAnswering),
      });
    expect(await read({}, true)).toEqual({ state: "ready" });
    expect(await read({})).toEqual({
      line: "Preparing voice recognition…",
      state: "downloading",
    });
    expect(await read({ speakers: false }, true)).toEqual({ state: "off" });
    expect(await read({ recognizes: false })).toBeNull();
    expect(await read({ openRouterKey: undefined })).toBeNull();
    expect(await read({ transcriber: "local", windows: false })).toBeNull();
    expect(await read({ transcriber: "local" })).toEqual({
      reason: "Local speech isn’t installed.",
      state: "failed",
    });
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
    let waits = 0;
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
      wait: () => {
        waits += 1;
        return Promise.resolve();
      },
    };
    await installSpeechOnMac(of, o);
    expect(ran).toEqual(["/app/identity", "download"]);
    expect(seen).toMatchObject([
      { line: "Preparing local speech…", state: "installing" },
      { line: "Downloading speech models… 0 of 44 MB (0%)" },
    ]);
    expect(waits).toBe(0);

    await expect(
      installSpeechOnMac(of, { ...o, run: () => Promise.resolve({ code: 1 }) })
    ).rejects.toThrow("speech software");
    expect(waits).toBe(1);
    expect(readSpeechRecord(home)).toMatchObject({ state: "failed" });

    ran.length = 0;
    await expect(
      installSpeechOnMac(of, { ...o, freeBytes: () => 1024 ** 3 })
    ).rejects.toThrow("Free 3 GB");
    expect(ran).toEqual([]);
    expect(existsSync(join(home, "state.json"))).toBe(true);
  });
});
