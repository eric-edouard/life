// Backups of the phone's raw audio (docs/sync.md, "Who owns what"; logic in backup.ts): the sealed packs and the
// phone's source.sqlite. Both are stored, neither is ever admitted as a job or read back by a processor.
// And one read: what the server holds of a recording imported from the old app.
import { createRoute, z } from "@hono/zod-openapi";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Context } from "hono";

import type { RawFile } from "../backup/index";
import {
  keepRaw,
  MAX_BACKUP_BYTES,
  rawPack,
  rawSnapshot,
  readBackup,
  readBackupState,
} from "../backup/index";
import type { Services } from "../services";
import { Hex64, Instant } from "../shared/index";
import { storedJobAudioOfSource } from "../store/index";
import { ApiError, json, router, SourceId, Stored, sizeLimit } from "./common";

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

export function backupRoutes({ audio, db }: Pick<Services, "audio" | "db">) {
  const app = router();
  return app
    .openapi(
      createRoute({
        description:
          "A sealed raw pack, content-addressed (`raw/<sourceId>/<name>-<sha256>.pack`), at most 64 MB, " +
          "with its hash in `X-Content-Sha256`. It holds everything the Pendant heard, dictation " +
          "included: stored, never processed. Idempotent: one already held answers `stored: false`.",
        method: "put",
        middleware: [sizeLimit(MAX_BACKUP_BYTES)] as const,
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
          "most 64 MB, hash in `X-Content-Sha256`. One per UTC date is kept, the last 7 dates; " +
          "idempotent for the same bytes.",
        method: "put",
        middleware: [sizeLimit(MAX_BACKUP_BYTES)] as const,
        path: "/backup/source-db/{sourceId}",
        request: {
          body,
          headers: ShaHeader,
          params: z.object({ sourceId: SourceId }),
        },
        responses: uploaded,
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
              job.key &&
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

  // Reads the body, checks it against the declared hash and keeps it; the answer for both uploads.
  async function keep(c: Context, file: RawFile) {
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength === 0 || sha256Hex(bytes) !== file.sha256) {
      return c.json(mismatch, 400);
    }
    const held = await readBackupState(db, audio, file);
    if (held === true) {
      return c.json({ stored: false }, 200);
    }
    if (
      held === false &&
      (await keepRaw(db, audio, file, new Uint8Array(bytes)))
    ) {
      return c.json({ stored: true }, 200);
    }
    c.header("Retry-After", "30");
    return c.json(unavailable, 503);
  }
}
