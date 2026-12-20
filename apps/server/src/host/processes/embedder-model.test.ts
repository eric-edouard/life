import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  EMBEDDER_DOWNLOAD_HOSTS,
  EMBEDDER_FILE,
  isAllowedEmbedderUrl,
} from "../../core/embedder";
import { sha256Hex } from "../../core/hash";
import { releasePath, takeOwned } from "../../core/lock";
import { setSettings } from "../../core/settings";
import { embedQuery } from "../../memory/search/vectors";
import { syncEmbedderModel } from "../watcher/watch-jobs";
import type { EmbedderModelSpec } from "./embedder-model";
import {
  cancelEmbedderModelDownload,
  embedderModelPath,
  embedderPartPath,
  ensureEmbedderModel,
  isEmbedderModelDisabled,
  parseValidContentRange,
  retryEmbedderModelDownload,
  verifyCachedEmbedderModel,
} from "./embedder-model";
import type { VoiceInputs, VoicePaths } from "./voice";
import { startVoiceChildren, VOICE_LAUNCHES } from "./voice";

const made: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-embedder-model-"));
  made.push(dir);
  return dir;
};

afterEach(() => {
  setSettings({ search: null });
  for (const dir of made.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const PAYLOAD = Buffer.from("synthetic-embeddinggemma-gguf-payload-0123456789");
const PAYLOAD_SHA = sha256Hex(PAYLOAD);
const LOOPBACK_HOSTS = new Set(["127.0.0.1"]);

function specFor(url: string, payload = PAYLOAD): EmbedderModelSpec {
  return {
    bytes: payload.byteLength,
    sha256: sha256Hex(payload),
    url,
  };
}

function startModelServer(
  handler: (req: Request, url: URL) => Response | Promise<Response>
) {
  const server = Bun.serve({
    fetch: (req) => handler(req, new URL(req.url)),
    hostname: "127.0.0.1",
    port: 0,
  });
  return {
    stop: () => {
      void server.stop(true);
    },
    url: (path = "/model.gguf") => `http://127.0.0.1:${server.port}${path}`,
  };
}

describe("embedder URL allowlist & Content-Range validation", () => {
  test("allows pinned Hugging Face and verified CDN redirect hosts over HTTPS only, refusing unlisted hosts", () => {
    expect(isAllowedEmbedderUrl(new URL(EMBEDDER_FILE.url))).toBe(true);
    for (const host of EMBEDDER_DOWNLOAD_HOSTS) {
      expect(isAllowedEmbedderUrl(new URL(`https://${host}/file.gguf`))).toBe(
        true
      );
      expect(isAllowedEmbedderUrl(new URL(`http://${host}/file.gguf`))).toBe(
        false
      );
    }
    expect(
      isAllowedEmbedderUrl(new URL("https://eu.aws.cdn.hf.co/xet/blob"))
    ).toBe(true);
    expect(
      isAllowedEmbedderUrl(new URL("https://evil.example/model.gguf"))
    ).toBe(false);
    expect(
      isAllowedEmbedderUrl(new URL("https://fake-huggingface.co/model.gguf"))
    ).toBe(false);
    expect(
      isAllowedEmbedderUrl(new URL("http://127.0.0.1:9999/model.gguf"))
    ).toBe(false);
  });

  test("parseValidContentRange validates exact offset, total, and bounds", () => {
    expect(parseValidContentRange("bytes 10-47/48", 10, 48)).toStrictEqual({
      end: 47,
      start: 10,
      total: 48,
    });
    expect(parseValidContentRange("bytes 0-47/48", 10, 48)).toBeNull();
    expect(parseValidContentRange("bytes 10-47/99", 10, 48)).toBeNull();
    expect(parseValidContentRange("bytes 10-48/48", 10, 48)).toBeNull();
    expect(parseValidContentRange("bytes */48", 10, 48)).toBeNull();
    expect(parseValidContentRange(null, 10, 48)).toBeNull();
  });
});

describe("on-demand embedder download lifecycle (M7)", () => {
  test("resumes partial .part via validated HTTP 206, verifies SHA-256, and fires onReady", async () => {
    const dir = scratch();
    const rangesSeen: (string | null)[] = [];
    const srv = startModelServer((req) => {
      const range = req.headers.get("range");
      rangesSeen.push(range);
      expect(range).toBe("bytes=16-");
      const tail = PAYLOAD.subarray(16);
      return new Response(tail, {
        headers: {
          "content-range": `bytes 16-${PAYLOAD.byteLength - 1}/${PAYLOAD.byteLength}`,
        },
        status: 206,
      });
    });
    try {
      const file = specFor(srv.url());
      writeFileSync(embedderPartPath(dir, file), PAYLOAD.subarray(0, 16));
      let readyPath: string | undefined;
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
        onReady: (p) => {
          readyPath = p;
        },
      });
      expect(outcome).toStrictEqual({
        path: embedderModelPath(dir, file),
        state: "ready",
      });
      expect(readyPath).toBe(embedderModelPath(dir, file));
      expect(rangesSeen).toStrictEqual(["bytes=16-"]);
      expect(readFileSync(embedderModelPath(dir, file))).toStrictEqual(PAYLOAD);
      expect(existsSync(embedderPartPath(dir, file))).toBe(false);

      // Second call sees already verified file without hitting network.
      const again = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
      });
      expect(again).toStrictEqual({
        path: embedderModelPath(dir, file),
        state: "already_ready",
      });
      expect(rangesSeen.length).toBe(1);
    } finally {
      srv.stop();
    }
  });

  test("handles HTTP 200 full restart when server ignores Range on existing .part", async () => {
    const dir = scratch();
    const srv = startModelServer(() => new Response(PAYLOAD, { status: 200 }));
    try {
      const file = specFor(srv.url());
      writeFileSync(embedderPartPath(dir, file), Buffer.from("stale-garbage"));
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
      });
      expect(outcome.state).toBe("ready");
      expect(readFileSync(embedderModelPath(dir, file))).toStrictEqual(PAYLOAD);
    } finally {
      srv.stop();
    }
  });

  test("resets .part and retries once cleanly on HTTP 416 Range Not Satisfiable", async () => {
    const dir = scratch();
    let calls = 0;
    const srv = startModelServer((req) => {
      calls += 1;
      if (req.headers.get("range") !== null) {
        return new Response("range invalid", { status: 416 });
      }
      return new Response(PAYLOAD, { status: 200 });
    });
    try {
      const file = specFor(srv.url());
      writeFileSync(embedderPartPath(dir, file), PAYLOAD.subarray(0, 10));
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
      });
      expect(outcome.state).toBe("ready");
      expect(calls).toBe(2);
      expect(readFileSync(embedderModelPath(dir, file))).toStrictEqual(PAYLOAD);
    } finally {
      srv.stop();
    }
  });

  test("rejects corrupted SHA-256, deletes .part, and leaves no .gguf file", async () => {
    const dir = scratch();
    const wrongBytes = Buffer.from(
      "corrupted-embeddinggemma-gguf-payload-9999999999"
    );
    expect(wrongBytes.byteLength).toBe(PAYLOAD.byteLength);
    const srv = startModelServer(
      () => new Response(wrongBytes, { status: 200 })
    );
    try {
      const file = specFor(srv.url(), PAYLOAD);
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
        retryBaseMs: 1,
      });
      expect(outcome).toMatchObject({
        reason: "hash_mismatch",
        state: "failed",
      });
      expect(existsSync(embedderModelPath(dir, file))).toBe(false);
      expect(existsSync(embedderPartPath(dir, file))).toBe(false);
    } finally {
      srv.stop();
    }
  });

  test("enforces exact byte ceiling while streaming before hashing and deletes .part", async () => {
    const dir = scratch();
    const oversized = Buffer.concat([PAYLOAD, Buffer.from("EXTRA-BYTES")]);
    const srv = startModelServer(
      () => new Response(oversized, { status: 200 })
    );
    try {
      const file = specFor(srv.url(), PAYLOAD);
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
        retryBaseMs: 1,
      });
      expect(outcome).toMatchObject({
        reason: "size_exceeded",
        state: "failed",
      });
      expect(existsSync(embedderPartPath(dir, file))).toBe(false);
      expect(existsSync(embedderModelPath(dir, file))).toBe(false);
    } finally {
      srv.stop();
    }
  });

  test("refuses insufficient disk space before download and cleans up .part", async () => {
    const dir = scratch();
    const file = specFor("http://127.0.0.1:9/model.gguf");
    writeFileSync(embedderPartPath(dir, file), PAYLOAD.subarray(0, 8));
    const outcome = await ensureEmbedderModel({
      allowedHosts: LOOPBACK_HOSTS,
      allowLoopbackHttp: true,
      diskHeadroomBytes: 1024,
      file,
      freeDiskBytes: () => Promise.resolve(512),
      modelsDir: dir,
    });
    expect(outcome).toMatchObject({
      reason: "disk_full",
      state: "failed",
    });
    expect(existsSync(embedderPartPath(dir, file))).toBe(false);
  });

  test("refuses redirects to unlisted hosts immediately without following or retrying", async () => {
    const dir = scratch();
    let hits = 0;
    const srv = startModelServer(() => {
      hits += 1;
      return new Response(null, {
        headers: { location: "https://unlisted.example/evil.gguf" },
        status: 302,
      });
    });
    try {
      const file = specFor(srv.url());
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
        retryBaseMs: 1,
      });
      expect(outcome).toMatchObject({
        reason: "disallowed_redirect",
        state: "failed",
      });
      expect(hits).toBe(1);
    } finally {
      srv.stop();
    }
  });

  test("persistent cancel stays honoured across ticks until explicit retry, and search.semanticModel=false disables", async () => {
    const dir = scratch();
    let hits = 0;
    const srv = startModelServer(() => {
      hits += 1;
      return new Response(PAYLOAD, { status: 200 });
    });
    try {
      const file = specFor(srv.url());
      cancelEmbedderModelDownload(dir, file);
      expect(isEmbedderModelDisabled(dir, file)).toBe(true);
      expect(
        (
          await ensureEmbedderModel({
            allowedHosts: LOOPBACK_HOSTS,
            allowLoopbackHttp: true,
            diskHeadroomBytes: 0,
            file,
            modelsDir: dir,
          })
        ).state
      ).toBe("cancelled");
      expect(hits).toBe(0);

      // Clear cancel marker -> disabled setting still blocks.
      retryEmbedderModelDownload(dir, file);
      setSettings({ search: { semanticModel: false } });
      expect(
        (
          await ensureEmbedderModel({
            allowedHosts: LOOPBACK_HOSTS,
            allowLoopbackHttp: true,
            diskHeadroomBytes: 0,
            file,
            modelsDir: dir,
          })
        ).state
      ).toBe("disabled");
      expect(hits).toBe(0);

      // Re-enable setting -> downloads cleanly.
      setSettings({ search: { semanticModel: true } });
      expect(
        (
          await ensureEmbedderModel({
            allowedHosts: LOOPBACK_HOSTS,
            allowLoopbackHttp: true,
            diskHeadroomBytes: 0,
            file,
            modelsDir: dir,
          })
        ).state
      ).toBe("ready");
      expect(hits).toBe(1);
    } finally {
      srv.stop();
    }
  });

  test("cross-process lock returns busy while held and cached-file integrity deletes corrupt .gguf", async () => {
    const dir = scratch();
    const file = specFor("http://127.0.0.1:9/model.gguf");
    const lockPath = `${embedderModelPath(dir, file)}.lock`;
    const owner = takeOwned(lockPath, "other-worker");
    expect(owner).not.toBeNull();
    try {
      const outcome = await ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file,
        modelsDir: dir,
      });
      expect(outcome).toStrictEqual({ state: "busy" });
    } finally {
      releasePath(lockPath, owner ?? undefined);
    }

    // Plant a corrupt cached .gguf of matching length: verifyCachedEmbedderModel must delete it.
    writeFileSync(embedderModelPath(dir, file), Buffer.alloc(file.bytes, 0x41));
    const verified = await verifyCachedEmbedderModel(dir, file);
    expect(verified).toBeUndefined();
    expect(existsSync(embedderModelPath(dir, file))).toBe(false);
  });

  test("offline startup gates VOICE_LAUNCHES.embedder, falls back to keyword search, and reconciles live on ready", async () => {
    const dir = scratch();
    const support = scratch();
    const at: VoicePaths = {
      helpers: "/app/Helpers",
      resources: "/app/Resources",
      serverEnv: join(support, "server.env"),
      support,
    };
    const baseInputs = (embedderModelPath?: string): VoiceInputs => ({
      at,
      backups: false,
      build: "b1",
      capable: false,
      embedderModelPath,
      extra: {},
      publicUrl: "http://127.0.0.1:47613",
      secrets: {},
      speakers: false,
      windows: false,
    });

    // Missing model -> launchd stops embedder cleanly (zero crash loops) & embedQuery falls back to words.
    expect(VOICE_LAUNCHES.embedder(baseInputs(undefined))).toBeUndefined();
    const stopped: string[] = [];
    const kept: string[] = [];
    const ops = {
      keep: (job: string) => {
        kept.push(job);
        return Promise.resolve();
      },
      loaded: () => Promise.resolve(false),
      stop: (job: string) => {
        stopped.push(job);
        return Promise.resolve();
      },
    };
    const offlineStates = await startVoiceChildren(baseInputs(undefined), ops);
    expect(offlineStates.embedder).toBe("off");
    expect(stopped).toContain("voice-embedder");
    const queryResult = await embedQuery("budget", null);
    expect(queryResult.vector).toBeUndefined();
    expect(queryResult.note).toContain("by words only");

    // Once verified model arrives via syncEmbedderModel, launchd reconciles live and embedder launches with model path.
    let reconciled = 0;
    let indexed = 0;
    const srv = startModelServer(() => new Response(PAYLOAD, { status: 200 }));
    try {
      const file = specFor(srv.url());
      await syncEmbedderModel({
        ensure: (opts) =>
          ensureEmbedderModel({
            ...opts,
            allowedHosts: LOOPBACK_HOSTS,
            allowLoopbackHttp: true,
            diskHeadroomBytes: 0,
            file,
            modelsDir: dir,
          }),
        hasJobs: () => true,
        isDisabled: () => false,
        isEligible: () => true,
        onReady: () => {
          indexed += 1;
        },
        reconcile: async () => {
          reconciled += 1;
          const readyPath = await verifyCachedEmbedderModel(dir, file);
          await startVoiceChildren(baseInputs(readyPath), ops);
        },
        verify: () => verifyCachedEmbedderModel(dir, file),
      });
      // First reconcile stopped stale missing job; second reconciled live after download!
      expect(reconciled).toBe(2);
      expect(indexed).toBe(1);
      expect(kept).toContain("voice-embedder");
      const launch = VOICE_LAUNCHES.embedder(
        baseInputs(embedderModelPath(dir, file))
      );
      expect(typeof launch === "object" ? launch.args : []).toContain(
        embedderModelPath(dir, file)
      );
      expect(PAYLOAD_SHA.length).toBe(64);
    } finally {
      srv.stop();
    }
  });
});
