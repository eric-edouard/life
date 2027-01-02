import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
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
import { parseValidContentRange } from "./embedder-download";
import type { EmbedderModelSpec } from "./embedder-model";
import {
  cancelEmbedderModelDownload,
  embedderCancelMarkerPath,
  embedderModelPath,
  embedderPartPath,
  ensureEmbedderModel,
  isEmbedderModelDisabled,
  readEmbedderModelStatus,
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
    const baseInputs = (modelPath?: string): VoiceInputs => ({
      at,
      backups: false,
      build: "b1",
      capable: false,
      embedderModelPath: modelPath,
      extra: {},
      publicUrl: "http://127.0.0.1:47613",
      recognizes: false,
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

  test("cross-process cancel marker aborts an active streaming download promptly and removes .part", async () => {
    const dir = scratch();
    const file = specFor("http://127.0.0.1:9/slow.gguf");
    const slowStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(PAYLOAD.subarray(0, 8));
        // Hold the stream open while another process writes the persistent cancel marker on disk.
        await Bun.sleep(5000);
        try {
          controller.enqueue(PAYLOAD.subarray(8));
          controller.close();
        } catch {
          // Expected when cancelled mid-stream.
        }
      },
    });
    const startedAt = Date.now();
    const downloadPromise = ensureEmbedderModel({
      allowedHosts: LOOPBACK_HOSTS,
      allowLoopbackHttp: true,
      diskHeadroomBytes: 0,
      fetchImpl: () =>
        Promise.resolve(new Response(slowStream, { status: 200 })),
      file,
      modelsDir: dir,
      onProgress: () => {
        // Simulate another process writing only the on-disk cancel marker (bypassing in-process activeAborts).
        writeFileSync(embedderCancelMarkerPath(dir, file), "cancelled\n");
      },
    });
    const outcome = await downloadPromise;
    expect(outcome).toStrictEqual({ state: "cancelled" });
    expect(Date.now() - startedAt).toBeLessThan(3000);
    expect(existsSync(embedderPartPath(dir, file))).toBe(false);
    expect(existsSync(embedderModelPath(dir, file))).toBe(false);
  });

  test("syncEmbedderModel recovers on the next tick if initial post-download launchd reconciliation failed", async () => {
    const dir = scratch();
    const srv = startModelServer(() => new Response(PAYLOAD, { status: 200 }));
    try {
      const file = specFor(srv.url());
      let loaded = false;
      let reconcileCalls = 0;
      let readyCalls = 0;
      let failNextReconcile = true;

      // Tick 1: downloads & atomically lands model, then post-download reconcile fails.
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
        hasJobs: () => false,
        isDisabled: () => false,
        isEligible: () => true,
        isEmbedderLoaded: () => Promise.resolve(loaded),
        onReady: () => {
          readyCalls += 1;
        },
        reconcile: () => {
          reconcileCalls += 1;
          if (failNextReconcile) {
            failNextReconcile = false;
            return Promise.reject(new Error("launchctl transient error"));
          }
          loaded = true;
          return Promise.resolve();
        },
        verify: () => verifyCachedEmbedderModel(dir, file),
      });
      // Model landed on disk, reconcile failed, so embedder is still unloaded.
      expect(existsSync(embedderModelPath(dir, file))).toBe(true);
      expect(loaded).toBe(false);
      expect(reconcileCalls).toBe(1);
      expect(readyCalls).toBe(0);

      // Tick 2: cached model verifies AND !isEmbedderLoaded() -> recovers reconciliation and triggers indexing!
      await syncEmbedderModel({
        hasJobs: () => false,
        isDisabled: () => false,
        isEligible: () => true,
        isEmbedderLoaded: () => Promise.resolve(loaded),
        onReady: () => {
          readyCalls += 1;
        },
        reconcile: () => {
          reconcileCalls += 1;
          loaded = true;
          return Promise.resolve();
        },
        verify: () => verifyCachedEmbedderModel(dir, file),
      });
      expect(loaded).toBe(true);
      expect(reconcileCalls).toBe(2);
      expect(readyCalls).toBe(1);

      // Tick 3: already loaded -> no redundant reconcile.
      await syncEmbedderModel({
        hasJobs: () => false,
        isDisabled: () => false,
        isEligible: () => true,
        isEmbedderLoaded: () => Promise.resolve(loaded),
        onReady: () => {
          readyCalls += 1;
        },
        reconcile: () => {
          reconcileCalls += 1;
          return Promise.resolve();
        },
        verify: () => verifyCachedEmbedderModel(dir, file),
      });
      expect(reconcileCalls).toBe(2);
      expect(readyCalls).toBe(1);
    } finally {
      srv.stop();
    }
  });

  test("readEmbedderModelStatus derives pending, downloading, disabled, and ready purely from disk", async () => {
    const dir = scratch();
    const payload = new Uint8Array(64 * 1024).fill(7);
    const sha256 = sha256Hex(payload);
    const file = {
      bytes: payload.length,
      sha256,
      url: "http://127.0.0.1/m.gguf",
    };

    expect(readEmbedderModelStatus(dir, file, true)).toEqual({
      downloadedBytes: 0,
      state: "pending",
      totalBytes: payload.length,
    });

    // Leftover .part without a live owner lock is resumable (`pending`), never falsely `downloading`.
    writeFileSync(embedderPartPath(dir, file), payload.subarray(0, 16_384));
    expect(readEmbedderModelStatus(dir, file, true)).toEqual({
      downloadedBytes: 16_384,
      state: "pending",
      totalBytes: payload.length,
    });

    // Only an active held lockfile counts as live `downloading`.
    const lockPath = `${embedderModelPath(dir, file)}.lock`;
    const owner = takeOwned(lockPath, "test-download");
    expect(owner).not.toBeNull();
    try {
      expect(readEmbedderModelStatus(dir, file, true)).toEqual({
        downloadedBytes: 16_384,
        state: "downloading",
        totalBytes: payload.length,
      });
    } finally {
      releasePath(lockPath, owner ?? undefined);
    }

    cancelEmbedderModelDownload(dir, file);
    expect(readEmbedderModelStatus(dir, file, true)).toEqual({
      downloadedBytes: 0,
      state: "disabled",
      totalBytes: payload.length,
    });

    retryEmbedderModelDownload(dir, file);
    expect(readEmbedderModelStatus(dir, file, false)).toEqual({
      downloadedBytes: 0,
      state: "disabled",
      totalBytes: payload.length,
    });

    writeFileSync(embedderModelPath(dir, file), payload);
    expect(await verifyCachedEmbedderModel(dir, file)).toBe(
      embedderModelPath(dir, file)
    );
    expect(readEmbedderModelStatus(dir, file, true)).toEqual({
      downloadedBytes: payload.length,
      state: "ready",
      totalBytes: payload.length,
    });
  });

  test("concurrent pair trigger and watcher tick execute a single download and skip redundant reconcile while another process downloads", async () => {
    const dir = scratch();
    const payload = new Uint8Array(32 * 1024).fill(9);
    const sha256 = sha256Hex(payload);
    let ensureCalls = 0;
    let reconcileCalls = 0;
    const gate = Promise.withResolvers<void>();
    const sharedDeps = {
      ensure: async (opts?: {
        onReady?: (path: string) => Promise<void> | void;
      }) => {
        ensureCalls += 1;
        await gate.promise;
        const path = join(dir, `${sha256}.gguf`);
        await opts?.onReady?.(path);
        return { path, state: "ready" as const };
      },
      hasJobs: () => false,
      isDisabled: () => false,
      isDownloading: () => false,
      isEligible: () => true,
      isEmbedderLoaded: () => Promise.resolve(false),
      onReady: () => undefined,
      reconcile: () => {
        reconcileCalls += 1;
        return Promise.resolve();
      },
      verify: () => Promise.resolve(undefined),
    };

    // Two concurrent triggers (immediate phone pairing + watcher tick) deduplicate to one execution.
    const first = syncEmbedderModel(sharedDeps);
    const second = syncEmbedderModel(sharedDeps);
    gate.resolve();
    await Promise.all([first, second]);
    expect([ensureCalls, reconcileCalls]).toEqual([1, 1]);

    // When another process already holds the download lock (`isDownloading() === true`), skip redundant reconcile and download.
    let crossProcessReconcile = 0;
    let crossProcessEnsure = 0;
    await syncEmbedderModel({
      ensure: () => {
        crossProcessEnsure += 1;
        return Promise.resolve({ state: "busy" as const });
      },
      hasJobs: () => true,
      isDisabled: () => false,
      isDownloading: () => true,
      isEligible: () => true,
      reconcile: () => {
        crossProcessReconcile += 1;
        return Promise.resolve();
      },
      verify: () => Promise.resolve(undefined),
    });
    expect([crossProcessEnsure, crossProcessReconcile]).toEqual([0, 0]);
  });

  test("WINDOWS_HOST enables local semantic search embedder", async () => {
    const { WINDOWS_HOST } = await import("../platform/host-platform-windows");
    expect(WINDOWS_HOST.runsEmbedder).toBe(true);
    expect(WINDOWS_HOST.localVoiceLaunch(() => "launched")).toBe("launched");
  });

  test("cancelEmbedderModelDownload tolerates unremovable .part (Windows handle lock) and active cancel cleans up after writer closes", async () => {
    const dir = scratch();
    const spec = specFor("http://127.0.0.1:1/model.gguf");
    const partPath = embedderPartPath(dir, spec);
    // A directory at `partPath` makes `rmSync(partPath, { force: true })` fail with EISDIR/EPERM, mimicking a Windows lock.
    mkdirSync(partPath, { recursive: true });
    expect(() => cancelEmbedderModelDownload(dir, spec)).not.toThrow();
    expect(existsSync(embedderCancelMarkerPath(dir, spec))).toBe(true);

    // Cancelling an active streamed download waits for the writer to close and removes `.part` cleanly.
    const activeDir = scratch();
    const firstChunkSent = Promise.withResolvers<void>();
    const server = startModelServer(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(PAYLOAD.subarray(0, 8));
          firstChunkSent.resolve();
        },
      });
      return new Response(body, {
        headers: { "content-length": String(PAYLOAD.byteLength) },
        status: 200,
      });
    });
    try {
      const activeSpec = specFor(server.url());
      const running = ensureEmbedderModel({
        allowedHosts: LOOPBACK_HOSTS,
        allowLoopbackHttp: true,
        diskHeadroomBytes: 0,
        file: activeSpec,
        freeDiskBytes: () => Promise.resolve(1024 * 1024),
        modelsDir: activeDir,
      });
      await firstChunkSent.promise;
      cancelEmbedderModelDownload(activeDir, activeSpec);
      const outcome = await running;
      expect(outcome).toEqual({ state: "cancelled" });
      expect(existsSync(embedderPartPath(activeDir, activeSpec))).toBe(false);
    } finally {
      server.stop();
    }
  });
});
