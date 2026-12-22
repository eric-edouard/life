// How capture and processing are doing, for the owner's own sessions (`GET /status`): the archive's
// invariants, the Pendant and phone as last reported, the Mac, the pipeline, the backup,
// transcription, and the problems and chain steps of the last day; its cheap part alone for the Mac
// host's poll (`GET /status/live`). Spending stays on the phone's route.

import { z } from "@hono/zod-openapi";
import { clock, DAY } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { macWatch } from "@voice/db/schema";

import type { Restic } from "../backup/index";
import { archiveHealth, backupStatus } from "../backup/index";
import type { Rolling } from "../intelligence/index";
import type { MacSocket, ModelCalls } from "../mac/index";
import { macView } from "../mac/index";
import type { ExcerptSampler } from "../naming/index";
import { Heartbeat, HeartbeatUpload, Instant } from "../shared/index";
import {
  diagnosticsSince,
  jobPipeline,
  lastSteps,
  latestHeartbeat,
  latestHeartbeatPerPhone,
  latestValidSummary,
  macRow,
  pendantRecording,
  runningSummaries,
  switches,
} from "../store/index";
import type { WakeDriftCache, WakeFlywheel } from "../wake/index";
import { summaryWait, summaryWaits } from "./conversation-state";
import { latency } from "./latency";

interface Parts {
  calls: ModelCalls;
  excerpts: ExcerptSampler;
  mac: MacSocket;
  restic: Restic | null;
  rolling: Rolling;
  wakeDrift?: WakeDriftCache;
  wakeFlywheel?: WakeFlywheel;
}

// `GET /status/live`, which the Mac host polls every 30 s: only what is cheap to read. What the
// phone last reported about itself and the Pendant, each iPhone's build, what the Mac says now, the pipeline, the
// backups and the switches.
export function liveStatus(
  db: Db,
  { calls, excerpts, mac, restic, rolling }: Parts
) {
  const beat = latestHeartbeat(db);
  return {
    backup: { ...backupStatus(db), restic: restic?.status() ?? null },
    identity: excerpts.identity(),
    mac: macStatus(mac, calls, macRow(db)),
    pendant: beat && pendantOf(beat),
    phoneHeartbeat: beat,
    // Each iPhone's own newest report: the one above is whichever phone spoke last.
    phones: latestHeartbeatPerPhone(db),
    pipeline: pipeline(db, calls, rolling),
    // The owner's switches: off, transcription or AI work waits until it is turned back on.
    switches: switches(),
    // Historical quota field: null since provider credit polling was removed.
    transcription: { quota: null },
  };
}

// `GET /status`: the live part, and the scans of the last day: the archive's invariants, latency,
// the chain's steps and the problems reported.
export function status(db: Db, parts: Parts) {
  const live = liveStatus(db, parts);
  const day = new Date(clock().getTime() - DAY);
  const problems = diagnosticsSince(db, day);
  return {
    ...live,
    // Every turn in exactly one live conversation, nothing left of retired ones: each count 0.
    archive: archiveHealth(db),
    // Summaries run only on the Mac (the Max plan); what waits is `pipeline.ai`. Chapters: seconds
    // from a chapter's end to its summary, median and 90th percentile over the last day.
    // Where each chain last got to: a push sent, a token stored, what the phone saw.
    lastStepsLast24h: lastSteps(db, day),
    problemsLast24h: Object.fromEntries(problems.map((p) => [p.kind, p.n])),
    // Latency: median and 90th percentile seconds over the last day, speech end to upload to words.
    transcription: { ...live.transcription, latency: latency(db, day) },
    // Cached wake-word drift report (zero raw text or audio), refreshed on the background cycle.
    wakeDrift: (() => {
      const drift = parts.wakeDrift?.get();
      return drift
        ? {
            ...drift,
            flywheel: parts.wakeFlywheel?.state() ?? null,
          }
        : null;
    })(),
  };
}

const iso = (ms: number | null | undefined) =>
  ms ? new Date(ms).toISOString() : null;

// What is backed up: the phone's packs and snapshots in the audio store, and the daily restic
// snapshot (null without RESTIC_*). Readers see it: no repository, no secret.
export const BackupStatus = z
  .object({
    latestSnapshotAt: Instant.nullable(),
    packBytes: z.int(),
    packs: z.int(),
    restic: z
      .object({
        lastError: z.string().nullable(),
        lastSnapshotAt: Instant.nullable(),
      })
      .nullable(),
  })
  .openapi("BackupStatus");

// Speaker recognition (apps/identity): whether the sampler is enabled, and how the service last
// answered (null: not since the server started). Off, voices are not named.
export const IdentityStatus = z
  .object({
    configured: z.boolean(),
    lastError: z.string().nullable(),
    lastOkAt: Instant.nullable(),
  })
  .openapi("IdentityStatus");

// Where the audio and the summaries are now, for the Mac host's menu: polled every 30 s, so a few
// small queries and the rolling drain's own list of what is due (runs.ts holds the rule).
export const Pipeline = z
  .object({
    ai: z.object({
      blockedBy: z.enum(summaryWaits).nullable(),
      lastSummaryAt: Instant.nullable(),
      running: z.array(
        z.object({
          conversationId: z.string(),
          startedAt: Instant,
          title: z.string().nullable(),
        })
      ),
      waiting: z.int(),
    }),
    transcription: z.object({
      atProvider: z.object({
        jobs: z.int(),
        oldestSentAt: Instant.nullable(),
      }),
      failedLast24h: z.int(),
      fragments: z.object({ seconds: z.number() }),
      lastTranscriptAt: Instant.nullable(),
      // forCredits: historical blocks waiting for credits until released under authorized cloud operation.
      waiting: z.object({
        blocks: z.int(),
        forCredits: z.int(),
        seconds: z.number(),
      }),
    }),
  })
  .openapi("Pipeline");

const pipeline = (db: Db, calls: ModelCalls, rolling: Rolling) => ({
  ai: aiNow(db, calls, rolling),
  transcription: transcriptionNow(db),
});

function transcriptionNow(db: Db): z.infer<typeof Pipeline>["transcription"] {
  const t = jobPipeline(db, clock().getTime() - DAY);
  return {
    atProvider: { jobs: t.submitted, oldestSentAt: iso(t.oldestSent) },
    failedLast24h: t.failed,
    fragments: { seconds: t.speechMs / 1000 },
    lastTranscriptAt: iso(t.lastTranscript),
    waiting: {
      blocks: t.queued,
      forCredits: t.forCredits,
      seconds: t.queuedSeconds,
    },
  };
}

function aiNow(
  db: Db,
  calls: ModelCalls,
  rolling: Rolling
): z.infer<typeof Pipeline>["ai"] {
  const running = runningSummaries(db);
  const [summary] = latestValidSummary(db);
  const rolls = new Set(running.map((r) => r.conversationId));
  return {
    blockedBy: summaryWait({ ai: switches().ai, macAble: calls.able() }),
    lastSummaryAt: iso(summary?.at),
    running: running.map((r) => ({
      conversationId: r.conversationId,
      startedAt: r.startedAt.toISOString(),
      title: r.ownerTitle ?? null,
    })),
    waiting: rolling.due().filter((id) => !rolls.has(id)).length,
  };
}

// The Pendant as the phone last saw it.
const { connection, pendant, recording } = HeartbeatUpload.shape;
export const PendantStatus = z
  .object({
    batteryPercent: pendant.shape.batteryPercent.unwrap().nullable(),
    charging: pendant.shape.charging.unwrap().nullable(),
    connection: connection.shape.state,
    knownAt: Heartbeat.shape.observedAt,
    recording: z.union([
      recording.shape.lastKnown.unwrap(),
      recording.shape.state,
    ]),
    recordingKnownAt: Heartbeat.shape.observedAt,
  })
  .openapi("PendantStatus");

const pendantOf = (
  beat: z.infer<typeof Heartbeat>
): z.infer<typeof PendantStatus> => ({
  batteryPercent: beat.pendant.batteryPercent ?? null,
  charging: beat.pendant.charging ?? null,
  connection: beat.connection.state,
  knownAt: beat.observedAt,
  ...pendantRecording(beat),
});

// The Mac helper: what its open socket says, else what it last left; null if never heard.
function macStatus(
  mac: MacSocket,
  calls: ModelCalls,
  stored: typeof macWatch.$inferSelect | undefined
) {
  const live = mac.live();
  const view = live ?? (stored ? macView(stored) : null);
  if (!view) {
    return null;
  }
  const dictatingSince = mac.dictatingSince();
  let state = live ? "watching" : "disconnected";
  if (view.asleep) {
    state = "asleep";
  }
  if (dictatingSince) {
    state = "dictating";
  }
  return {
    ...view,
    connected: live !== null,
    dictatingSince,
    // Whether model calls run now, and why not (auth, limit).
    llm: calls.state(),
    state,
  };
}
