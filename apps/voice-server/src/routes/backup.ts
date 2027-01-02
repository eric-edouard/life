// Backups of the phone's raw audio (docs/sync.md, "Who owns what"; logic in backup.ts): the sealed packs and the
// phone's source.sqlite. Both are stored, neither is ever admitted as a job or read back by a processor.
// And one read: what the server holds of a recording imported from the old app.
import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRoute, z } from "@hono/zod-openapi";
import { sha256Hasher } from "@life/server/src/core/hash";
import type { Context } from "hono";

import type { RawFile } from "../backup/index";
import {
  keepRaw,
  MAX_BACKUP_BYTES,
  MAX_SNAPSHOT_BYTES,
  rawPack,
  rawSnapshot,
  readBackup,
  readBackupState,
} from "../backup/index";
import type { Services } from "../services";
import { Hex64, Instant } from "../shared/index";
import { reportError, storedJobAudioOfSource } from "../store/index";
import {
  ApiError,
  json,
  payloadTooLarge,
  router,
  SourceId,
  Stored,
} from "./common";

const ImportedRecordingId = z.string().regex(/^[A-Za-z0-9._-]{1,121}$/);
const Name = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ShaHeader = z.object({ "x-content-sha256": Hex64 });
const body = {
  content: {
    "application/octet-stream": {
      schema: z.string().openapi({ format: "binary", type: "string" }),
    },
  },
  required: true,
};
const uploaded = {
  200: json(Stored, "Held; `stored` is false when it already was"),
  400: json(ApiError, "The body does not hash to X-Content-Sha256"),
  413: json(ApiError, "Over 64 MB"),
  503: json(ApiError, "The audio store is down (audio_store_unavailable)"),
};
const mismatch = {
  error: "audio_hash_mismatch" as const,
  message: "the body does not match X-Content-Sha256",
};
const unavailable = {
  error: "audio_store_unavailable" as const,
  message: "the audio store is down; send it again later",
};

export function backupRoutes({ audio, config, db }: Services) {
  const app = router();
  return app
    .openapi(
      createRoute({
        description:
          "A sealed raw pack, content-addressed (`raw/<sourceId>/<name>-<sha256>.pack`), at most 64 MB, " +
          "with its hash in `X-Content-Sha256`. It holds everything the Pendant heard, dictation " +
          "included: stored, never processed. Idempotent: one already held answers `stored: false`.",
        method: "put",
        path: "/backup/packs/{sourceId}/{name}",
        request: {
          body,
          headers: ShaHeader,
          params: z.object({ name: Name, sourceId: SourceId }),
        },
        responses: uploaded,
      }),
      (c) => {
        const { name, sourceId } = c.req.valid("param");
        const sha = c.req.valid("header")["x-content-sha256"];
        return keep(c, rawPack(sourceId, name, sha));
      }
    )
    .openapi(
      createRoute({
        description:
          "A snapshot of the phone's source.sqlite (the receipts that tell how to read the packs), at " +
          "most 1 GiB, hash in `X-Content-Sha256`. One per UTC date is kept, the last 7 dates; " +
          "idempotent for the same bytes.",
        method: "put",
        path: "/backup/source-db/{sourceId}",
        request: {
          body,
          headers: ShaHeader,
          params: z.object({ sourceId: SourceId }),
        },
        responses: { ...uploaded, 413: json(ApiError, "Over 1 GiB") },
      }),
      (c) => {
        const { sourceId } = c.req.valid("param");
        const sha = c.req.valid("header")["x-content-sha256"];
        return keep(c, rawSnapshot(sourceId, sha));
      }
    )
    .openapi(
      createRoute({
        description:
          "What the server holds of this source's raw backup: each pack's name, hash and size, and the " +
          "newest source.sqlite snapshot. The phone uploads only what is missing.",
        method: "get",
        path: "/backup/{sourceId}",
        request: { params: z.object({ sourceId: SourceId }) },
        responses: {
          200: json(
            z
              .object({
                keptLess: z
                  .array(z.tuple([z.int(), z.int().nullable()]))
                  .optional()
                  .openapi({
                    description:
                      "The stretches of time (epoch ms) whose recordings the owner doesn't keep whole. The phone sends " +
                      "no raw audio of them, and lets go of it once their speech was sent. Absent when there are none.",
                  }),
                latestSnapshot: z
                  .object({
                    bytes: z.int(),
                    date: z.string(),
                    sha256: Hex64,
                    uploadedAt: Instant,
                  })
                  .optional(),
                packs: z.array(
                  z.object({ bytes: z.int(), name: z.string(), sha256: Hex64 })
                ),
              })
              .openapi("BackupHeld"),
            "The source's held files"
          ),
        },
      }),
      async (c) =>
        c.json(await readBackup(db, audio, c.req.valid("param").sourceId), 200)
    )
    .openapi(
      createRoute({
        description:
          "The audio the server holds of one recording imported from the old app (source " +
          "`import:<oldId>`): each completed job whose audio the audio store holds now, hashing to the job's, with " +
          "the capture stretches it keeps. The phone drops its own copy of the recording only when " +
          "these cover it. Read-only.",
        method: "get",
        path: "/imported-recordings/{oldId}/audio",
        request: { params: z.object({ oldId: ImportedRecordingId }) },
        responses: {
          200: json(
            z
              .object({
                jobs: z.array(
                  z.object({
                    jobId: z.uuid(),
                    segments: z.array(z.tuple([z.int(), z.int()])),
                  })
                ),
              })
              .openapi("ImportedRecordingAudio"),
            "The jobs whose audio is held; none when the server holds none"
          ),
          503: json(
            ApiError,
            "The audio store is down (audio_store_unavailable)"
          ),
        },
      }),
      async (c) => {
        const sourceId = `import:${c.req.valid("param").oldId}`;
        const held: { jobId: string; segments: [number, number][] }[] = [];
        try {
          // Sequential reads: an imported recording has a few jobs.
          for (const job of storedJobAudioOfSource(db, sourceId)) {
            if (
              job.key !== null &&
              job.key !== "" &&
              job.map &&
              (await audio.matches(job.key, job.sha256))
            ) {
              held.push({ jobId: job.id, segments: job.map.segments });
            }
          }
        } catch {
          c.header("Retry-After", "30");
          return c.json(unavailable, 503);
        }
        return c.json({ jobs: held }, 200);
      }
    );

  // Count streamed bytes here. Hono bodyLimit buffers chunked bodies. Startup clears interrupted .part files.
  async function keep(c: Context, file: RawFile) {
    const limit = file.kind === "pack" ? MAX_BACKUP_BYTES : MAX_SNAPSHOT_BYTES;
    const tooLarge = () => c.json(payloadTooLarge(limit), 413);
    if (Number(c.req.header("content-length")) > limit) {
      return tooLarge();
    }
    const stream = c.req.raw.body;
    if (!stream) {
      return c.json(mismatch, 400);
    }
    const dir = config.AUDIO_DIR ?? tmpdir();
    const path = join(dir, `voice-${randomUUID()}.part`);
    let size = 0;
    try {
      if (config.AUDIO_DIR !== undefined) {
        await mkdir(dir, { recursive: true });
      }
      const hash = sha256Hasher();
      const part = await open(path, "wx", 0o600);
      try {
        await stream.pipeTo(
          new WritableStream<Uint8Array>({
            async write(chunk) {
              size += chunk.length;
              if (size > limit) {
                throw new Error("backup too large");
              }
              hash.update(chunk);
              await part.writeFile(chunk);
            },
          }),
          { signal: AbortSignal.timeout(15 * 60_000) }
        );
      } finally {
        await part.close();
      }
      if (!size || hash.digest("hex") !== file.sha256) {
        return c.json(mismatch, 400);
      }
      const held = await readBackupState(db, audio, file);
      if (held === true) {
        return c.json({ stored: false }, 200);
      }
      if (held === false && (await keepRaw(db, audio, file, Bun.file(path)))) {
        return c.json({ stored: true }, 200);
      }
    } catch {
      if (size > limit) {
        return tooLarge();
      }
    } finally {
      await rm(path, { force: true }).catch((error: unknown) =>
        reportError(db, "backup staging cleanup", error)
      );
    }
    c.header("Retry-After", "30");
    return c.json(unavailable, 503);
  }
}
