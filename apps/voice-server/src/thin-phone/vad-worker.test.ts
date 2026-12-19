import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { z } from "zod";

const WORKER_FILE = resolve(import.meta.dir, "vad-worker.ts");

// Runs vad-worker in an isolated Bun process so onnxruntime-web's Emscripten glue never
// pollutes globalThis.Worker for other test files in the same bun test runner.
const HARNESS = `
import * as ort from "onnxruntime-web";
import { OpusDecoder as RealOpusDecoder } from "opus-decoder";

let liveDecoders = 0;
let failNextDecode = false;
let failNextSessionInit = false;
let sessionCreateAttempts = 0;

const realCreate = ort.InferenceSession.create.bind(ort.InferenceSession);
ort.InferenceSession.create = (...args) => {
  sessionCreateAttempts += 1;
  if (failNextSessionInit) {
    failNextSessionInit = false;
    return Promise.reject(new Error("transient onnx init failure"));
  }
  return realCreate(...args);
};

class TrackedOpusDecoder extends RealOpusDecoder {
  constructor(options) {
    super(options);
    liveDecoders += 1;
    const origFree = this.free.bind(this);
    this.free = () => {
      liveDecoders -= 1;
      origFree();
    };
    const origReset = this.reset.bind(this);
    this.reset = () => {
      liveDecoders += 1;
      return origReset();
    };
    const origDecode = this.decodeFrame.bind(this);
    this.decodeFrame = (frame) => {
      if (failNextDecode) {
        failNextDecode = false;
        throw new Error("corrupt opus frame");
      }
      return origDecode(frame);
    };
  }
}

Bun.plugin({
  name: "mock-opus-decoder",
  setup(build) {
    build.module("opus-decoder", () => ({
      exports: { OpusDecoder: TrackedOpusDecoder },
      loader: "object",
    }));
  },
});

await import(process.env.VAD_WORKER_FILE);

const send = (req) =>
  new Promise((resolve) => {
    const orig = globalThis.postMessage;
    globalThis.postMessage = (msg) => {
      globalThis.postMessage = orig;
      resolve(msg);
    };
    globalThis.onmessage({ data: req });
  });

failNextSessionInit = true;
const initFail = await send({
  continues: false,
  end: 1000,
  final: false,
  id: 1,
  packets: [],
  start: 0,
  stream: "init-fail",
});
const liveAfterInitFail = liveDecoders;
const staleInit = await send({
  continues: true,
  end: 2000,
  final: true,
  id: 2,
  packets: [],
  start: 1000,
  stream: "init-fail",
});
const recovered = await send({
  continues: false,
  end: 1000,
  final: true,
  id: 3,
  packets: [],
  start: 0,
  stream: "init-ok",
});
const liveAfterRecover = liveDecoders;

failNextDecode = true;
const decodeFail = await send({
  continues: false,
  end: 1000,
  final: false,
  id: 10,
  packets: [{ at: 0, data: new Uint8Array([1, 2, 3]) }],
  start: 0,
  stream: "decode-fail",
});
const liveAfterDecodeFail = liveDecoders;
const staleDecode = await send({
  continues: true,
  end: 2000,
  final: true,
  id: 11,
  packets: [],
  start: 1000,
  stream: "decode-fail",
});

console.log(
  JSON.stringify({
    decodeFailError: decodeFail.error,
    initFailError: initFail.error,
    liveAfterDecodeFail,
    liveAfterInitFail,
    liveAfterRecover,
    recoveredError: recovered.error ?? null,
    recoveredProbCount: recovered.labels?.probabilities?.length ?? 0,
    sessionCreateAttempts,
    staleDecodeError: staleDecode.error,
    staleInitError: staleInit.error,
  })
);
process.exit(0);
`;

describe("vad-worker error recovery and WASM cleanup", () => {
  it("clears failed ONNX init session and frees WASM OpusDecoder on decode/score errors", async () => {
    const proc = Bun.spawn([process.execPath, "-e", HARNESS], {
      cwd: import.meta.dir,
      env: { ...process.env, VAD_WORKER_FILE: WORKER_FILE },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    const result = z
      .object({
        decodeFailError: z.string(),
        initFailError: z.string(),
        liveAfterDecodeFail: z.number(),
        liveAfterInitFail: z.number(),
        liveAfterRecover: z.number(),
        recoveredError: z.string().nullable(),
        recoveredProbCount: z.number(),
        sessionCreateAttempts: z.number(),
        staleDecodeError: z.string(),
        staleInitError: z.string(),
      })
      .parse(JSON.parse(stdout.trim()));

    expect(result.initFailError).toContain("transient onnx init failure");
    expect(result.liveAfterInitFail).toBe(0);
    expect(result.staleInitError).toContain("no piece init-fail");
    expect(result.recoveredError).toBeNull();
    expect(result.recoveredProbCount).toBeGreaterThan(0);
    expect(result.sessionCreateAttempts).toBe(2);
    expect(result.liveAfterRecover).toBe(0);

    expect(result.decodeFailError).toContain("corrupt opus frame");
    expect(result.liveAfterDecodeFail).toBe(0);
    expect(result.staleDecodeError).toContain("no piece decode-fail");
  });
});
