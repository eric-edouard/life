import { z } from "@hono/zod-openapi";
import { isTimeZone } from "@life/server/src/core/time-zone";
import { heartbeatReasons } from "@voice/db/schema";

import { Instant } from "./wire";

// Request bodies past these are refused before parsing. A crash with every thread's stack is
// a few hundred kilobytes; the phone caps the frames it sends.
export const MAX_DIAGNOSTIC_BYTES = 1024 * 1024;
export const MAX_HEARTBEAT_BYTES = 16 * 1024;
export const Short = z.string().max(200);
// Mach-O UUIDs carry no RFC 9562 version bits, so any 8-4-4-4-12 hex.
export const BinaryUuid = z.guid();
export const Count = z.int().nonnegative();
export const Build = z.object({
  appBuild: Short,
  appVersion: Short,
  device: Short.describe('Model identifier, "iPhone17,1".'),
  os: Short,
});
export const connectionStates = [
  "idle",
  "bluetooth_off",
  "unauthorized",
  "unsupported",
  "scanning",
  "scan_timed_out",
  "connecting",
  "discovering",
  "pairing_pending",
  "ready",
  "busy_elsewhere",
  "disconnected",
] as const;
export const recordingStates = [
  "unknown",
  "recording",
  "paused",
  "pause_requested",
  "resume_requested",
  "failed",
] as const;
export const syncPhases = [
  "idle",
  "requesting_status",
  "downloading",
  "persisting",
  "acking",
  "gap_recorded",
  "caught_up",
  "failed",
] as const;
export const incidentKinds = [
  "integrity_conflict",
  "encrypted_audio",
  "undecodable_page",
  "storage_write_failed",
  "recording_stopped_unexpectedly",
  "recording_control_failed",
] as const;
export const HeartbeatUpload = z
  .object({
    backlog: z
      .object({
        estimatedSeconds: z.number().nonnegative().optional(),
        observedAt: Instant,
        pages: Count,
      })
      .optional(),
    build: Build.extend({ executableUUID: BinaryUuid.optional() }),
    connection: z.object({
      disconnectReason: z
        .enum(["link_lost", "connect_failed", "cancelled"])
        .optional(),
      lastContact: Instant.optional(),
      lastReply: Instant.optional(),
      since: Instant,
      state: z.enum(connectionStates),
    }),
    droppedMessages: Count.optional().describe(
      "Pendant messages the phone dropped since launch: a malformed fragment or one that didn't decode."
    ),
    focus: z
      .boolean()
      .optional()
      .describe(
        "Whether a Focus is on (sleep, driving and do not disturb show alike): what the owner is doing now, for when Life asks."
      ),
    id: z.uuid(),
    incidents: z.array(z.enum(incidentKinds)).max(16),
    observedAt: Instant,
    onCall: z
      .boolean()
      .optional()
      .describe("Whether a phone call is connected now."),
    pendant: z.object({
      batteryPercent: z.int().optional(),
      charging: z.enum(["charging", "unverified"]).optional(),
      freePages: Count.optional(),
      isLinked: z.boolean().optional(),
      totalPages: Count.optional(),
    }),
    phone: z.object({
      batteryLevel: z.number().min(0).max(1).optional(),
      charging: z.boolean().optional(),
      freeBytes: Count.optional(),
      lowPowerMode: z.boolean(),
    }),
    reason: z.enum(heartbeatReasons),
    recording: z.object({
      lastKnown: z
        .enum(["recording", "not_recording", "listening", "unknown"])
        .optional(),
      lastKnownAt: Instant.optional(),
      state: z.enum(recordingStates),
    }),
    sync: z.enum(syncPhases),
    uploads: z
      .object({
        failedJobs: Count.describe(
          "Audio analysis jobs given up on until the app's next launch"
        ),
        failing: z
          .boolean()
          .describe("The last upload failed, other than the network"),
        heardThrough: Instant.optional().describe(
          "How far the phone's analysis reaches"
        ),
        heavyWorkAllowed: z
          .boolean()
          .describe(
            "False while the phone defers speech processing or uploads"
          ),
        lastErrorStatus: z
          .int()
          .optional()
          .describe(
            "The server's HTTP status for that failure; absent when the phone itself failed"
          ),
        storedThrough: Instant.optional().describe(
          "Where the newest audio stored on the phone ends"
        ),
        unsentSeconds: z
          .number()
          .nonnegative()
          .describe("Kept speech on the phone the server doesn't have yet"),
      })
      .optional()
      .describe("Why speech may be late: counts and codes only."),
    timeZone: z
      .string()
      .refine(isTimeZone, "not an IANA time zone")
      .optional()
      .describe(
        "The phone's time zone, \"Europe/Berlin\": the owner's days and times follow it."
      ),
    wakes: z
      .object({
        bytes24h: Count,
        duplicates24h: Count,
        last24h: Count,
        lastAt: Instant.optional(),
        pagesSaved24h: Count,
      })
      .describe("Background wakes: counts only."),
  })
  .openapi("HeartbeatUpload");
export const Heartbeat = HeartbeatUpload.extend({
  receivedAt: Instant,
}).openapi("Heartbeat");
