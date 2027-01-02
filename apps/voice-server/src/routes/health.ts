// Health: liveness, the phone's heartbeats, diagnostics and push token, the event trail, and
// the status the owner's sessions read.
import { createRoute, z } from "@hono/zod-openapi";
import { PUSH_TOKEN } from "@life/push-relay/apns-request";
import {
  ActivityAround,
  EntryPhase,
  GOOGLE_TOKEN,
  Push,
} from "@life/push-relay/push";
import { diagnosticKinds } from "@voice/db/schema";

import {
  BackupStatus,
  IdentityStatus,
  liveStatus,
  PendantStatus,
  Pipeline,
  status,
} from "../reads/index";
import type { Services } from "../services";
import {
  Heartbeat,
  HeartbeatUpload,
  Instant,
  MAX_DIAGNOSTIC_BYTES,
  OffsetInstant,
  MAX_HEARTBEAT_BYTES,
} from "../shared/index";
import {
  AppEvent,
  deletePushTokens,
  Diagnostic,
  DiagnosticUpload,
  Event,
  listDiagnostics,
  listEvents,
  record,
  storeAppEvent,
  storeDiagnostic,
  storeHeartbeat,
  storePushToken,
  tokenPrefix,
} from "../store/index";
import {
  ActivityAskId,
  ApiError,
  callerClientIdOf,
  json,
  Notified,
  router,
  Stored,
  sizeLimit,
} from "./common";
import { SwitchesView } from "./switches";
import { MacLlmView } from "./sync";

const MAX_EVENT_BYTES = 8 * 1024;
const LiveStatus = z
  .object({
    backup: BackupStatus,
    identity: IdentityStatus,
    mac: z
      .object({ llm: MacLlmView })
      .describe("Whether model calls run on this computer now, and why not"),
    pendant: PendantStatus.nullable().describe(
      "The Pendant as the phone that last knew it saw it; null before any heartbeat"
    ),
    phoneHeartbeats: z
      .array(Heartbeat)
      .describe(
        "Each phone's last heartbeat of the last day, by model, newest first; none in a day, the last one there is"
      ),
    phones: z
      .array(
        z.object({
          build: z.string().describe("The build it runs, `appBuild`"),
          model: z
            .string()
            .describe(
              'Its model identifier, "iPhone18,3"; "unknown" when unnamed'
            ),
          runningSince: Instant.describe(
            "Its first heartbeat on that build after one on another"
          ),
          seenAt: Instant.describe("Its newest heartbeat"),
        })
      )
      .describe(
        "Each phone heard from in the last 30 days, by model, newest first"
      ),
    pipeline: Pipeline,
    switches: SwitchesView,
    transcription: z.object({
      quota: z
        .unknown()
        .describe(
          "Historical quota field; null since provider credit polling was removed"
        ),
    }),
  })
  .openapi("LiveStatus");
const Status = LiveStatus.extend({
  archive: z.unknown().describe("The archive's invariants, each count 0"),
  lastStepsLast24h: z.unknown().describe("Each chain step's latest event"),
  problemsLast24h: z.unknown().describe("Crashes and errors, by kind"),
  transcription: z.unknown().describe("Transcription status and latency"),
  wakeDrift: z
    .unknown()
    .nullable()
    .optional()
    .describe("Cached wake-word drift report (no raw text or audio)"),
}).openapi("Status");

export function healthRoutes(
  s: Pick<
    Services,
    | "calls"
    | "db"
    | "excerpts"
    | "health"
    | "heyLife"
    | "isClientPaired"
    | "notice"
    | "restic"
    | "rolling"
    | "wakeDrift"
    | "wakeFlywheel"
  >
) {
  const { db } = s;
  return router()
    .openapi(
      createRoute({
        method: "get",
        path: "/health",
        responses: { 200: json(z.object({ ok: z.boolean() }), "Alive") },
        security: [],
      }),
      (c) => c.json({ ok: true }, 200)
    )
    .openapi(
      createRoute({
        description:
          "The phone's capture health: at most every 6 h while the app runs, at once on each " +
          "change of the Pendant's connection or recording, and on notable events. " +
          "Idempotent by id. Kept 90 days.",
        method: "post",
        middleware: [sizeLimit(MAX_HEARTBEAT_BYTES)] as const,
        path: "/health/heartbeat",
        request: {
          body: {
            content: { "application/json": { schema: HeartbeatUpload } },
            required: true,
          },
        },
        responses: {
          200: json(Stored, "Stored, or already stored"),
          413: json(ApiError, "Body too large"),
        },
      }),
      (c) =>
        c.json(
          {
            stored: storeHeartbeat(
              db,
              c.req.valid("json"),
              callerClientIdOf(c)
            ),
          },
          200
        )
    )
    .openapi(
      createRoute({
        description:
          "The app's push token (Apple's, hex, or Google's), for silent pushes and alerts. A push names its kind and " +
          "ids, never words. Sent by the app's sync runs until this server has it; replaces the one before.",
        method: "put",
        path: "/notifications/push-token",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z.object({
                  token: z.union([
                    z.string().regex(PUSH_TOKEN),
                    z.string().regex(GOOGLE_TOKEN),
                  ]),
                }),
              },
            },
            required: true,
          },
        },
        responses: { 200: json(Stored, "Stored") },
      }),
      (c) => {
        const { token } = c.req.valid("json");
        storePushToken(db, token);
        record(db, "apns.token_stored", {
          kind: "alert",
          token: tokenPrefix(token),
        });
        return c.json({ stored: true }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "Deletes stored alert push tokens (Apple APNs or Android FCM) for a revoked paired phone, or all tokens " +
          "except `keep` when `all` is true. LIFE token only.",
        method: "delete",
        path: "/notifications/push-tokens",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z
                  .object({
                    all: z.boolean().optional(),
                    keep: z
                      .array(z.string().min(1).max(600))
                      .max(50)
                      .optional(),
                    tokens: z
                      .array(z.string().min(1).max(600))
                      .max(50)
                      .optional(),
                  })
                  .strict(),
              },
            },
            required: true,
          },
        },
        responses: {
          200: json(
            z.object({
              cleared: z.boolean(),
              deleted: z.number().int().nonnegative(),
            }),
            "Cleared"
          ),
        },
      }),
      (c) => {
        const body = c.req.valid("json");
        const deleted = deletePushTokens(db, body);
        return c.json({ cleared: true, deleted }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "A Live Activity push token registered by Life on behalf of a verified paired phone OAuth `clientId`: " +
          "with no `askId`, its push-to-start token (one per phone); with one, the token of the activity showing " +
          "that ask (the id the phone named it by on its wake), which gets the ask's owed state at once. LIFE token only.",
        method: "put",
        path: "/notifications/live-activity-token",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z
                  .object({
                    askId: ActivityAskId.optional(),
                    clientId: z.string().min(1).max(500),
                    token: z.string().regex(PUSH_TOKEN),
                  })
                  .strict(),
              },
            },
            required: true,
          },
        },
        responses: { 200: json(Stored, "Stored") },
      }),
      async (c) => {
        const { askId, clientId, token } = c.req.valid("json");
        await s.heyLife.tokenStored(token, askId, clientId);
        return c.json({ stored: true }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "Clears stored Live Activity push tokens for one revoked paired phone (`clientId`), or all tokens when " +
          "omitted. When `clearAsks` is true (no paired phones remain) or `clientId` is omitted, also clears held " +
          "active and completed ask words and cancels pending finalization timers. LIFE token only.",
        method: "delete",
        path: "/notifications/live-activity-tokens",
        request: {
          query: z
            .object({
              clearAsks: z.enum(["1", "true", "0", "false"]).optional(),
              clientId: z.string().min(1).max(500).optional(),
            })
            .strict(),
        },
        responses: {
          200: json(
            z.object({
              activityTokens: z.number().int().nonnegative(),
              asksCleared: z.number().int().nonnegative(),
              cleared: z.boolean(),
              startTokens: z.number().int().nonnegative(),
            }),
            "Cleared"
          ),
        },
      }),
      (c) => {
        const { clearAsks, clientId } = c.req.valid("query");
        const counts = s.heyLife.clearTokens({
          clearAsks: clearAsks === "1" || clearAsks === "true",
          clientId,
        });
        return c.json({ ...counts, cleared: true }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "What Life says of an ask, for its Live Activity on the phone: where it stands (answering and its step, the " +
          "answer's first line, or its end), the words asked, what needs the owner and the agents at work. The one push " +
          "that carries words (the owner's rulings of 21 and 22 Dec 2026). `ask` names one by voice by the start of a " +
          "wake it holds, one typed in the app by the phone's id. Sent to the ask's activities, or kept until the phone " +
          "hands a token over. `isEnd` ends it (one by voice once no follow-up can still join); `isNews` false lets " +
          "Apple hold it. `stored` is true once nothing more is owed here (sent, kept for the token, or the activity " +
          "gone); false when Apple couldn't take it now, so Life tries again.",
        method: "post",
        path: "/notifications/live-activity",
        request: {
          body: {
            content: {
              "application/json": {
                schema: z
                  .object({
                    around: ActivityAround,
                    ask: z.union([
                      z.object({ wakeStart: OffsetInstant }).strict(),
                      z
                        .object({ askedAt: OffsetInstant, id: ActivityAskId })
                        .strict(),
                    ]),
                    asked: z.string().max(4000).optional(),
                    isDeleted: z.boolean().optional(),
                    isEnd: z.boolean(),
                    isNews: z.boolean(),
                    phase: EntryPhase,
                  })
                  .strict(),
              },
            },
            required: true,
          },
        },
        responses: {
          200: json(
            z.object({
              held: z.boolean(),
              stored: z.boolean(),
              sent: z.boolean(),
            }),
            "Sent, or held for the activity's token"
          ),
        },
      }),
      async (c) => {
        const { ask, ...snapshot } = c.req.valid("json");
        const answer =
          "id" in ask
            ? await s.heyLife.toldTyped(
                ask.id,
                Date.parse(ask.askedAt),
                snapshot
              )
            : await s.heyLife.told(Date.parse(ask.wakeStart), snapshot);
        return c.json(
          { held: answer.held, sent: answer.sent, stored: answer.taken },
          200
        );
      }
    )
    .openapi(
      createRoute({
        description:
          "A push to the phone that another app of the owner's asks for (Life: each card, the cards " +
          "no longer open, an appointment it added, each voice ask it heard). Ids only, never a word, " +
          "a name or a count: a `kind` from `apps/push-relay/push.ts` (Life's contract) and its `pushId`, 16 hex, " +
          "which the phone routes on and rewrites the notification from; `level` is Apple's interruption " +
          "level (`passive` makes no sound). Words and a badge are refused. `except`, a comma list of push token " +
          "digests, leaves out phones that need none (`reason` `excepted` when none is left). Sent once, recorded as an " +
          "`apns.*` event of kind `notice`; `stored` is true even when no push is sent; `sent` says whether Apple or Google took it.",
        method: "post",
        path: "/notifications",
        request: {
          query: z.object({ except: z.string().max(2000).optional() }),
          body: {
            content: {
              "application/json": {
                schema: Push,
              },
            },
            required: true,
          },
        },
        responses: {
          200: json(
            Notified,
            "Sent, or recorded as skipped (`sent` false, with its `reason`)"
          ),
        },
      }),
      async (c) => {
        const answer = await s.notice(
          c.req.valid("json"),
          c.req.valid("query").except?.split(",")
        );
        return c.json({ ...answer, stored: true }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "How capture and processing are doing, for the owner's own sessions: the archive's " +
          "invariants, the Pendant and phone as last reported, the model calls, the backups, " +
          "transcription latency, where audio and summaries are (`pipeline`), and the " +
          "last day's problems and chain steps. It scans the last day: call it on demand, poll " +
          "`/status/live`. Spending is not here.",
        method: "get",
        path: "/status",
        responses: { 200: json(Status, "Status") },
      }),
      async (c) => c.json(await status(db, s, callerClientIdOf(c)), 200)
    )
    .openapi(
      createRoute({
        description:
          "The cheap part of `/status`, for the Mac host's menu, polled every 30 s: the pipeline, " +
          "the backups, speaker recognition, the Mac, the Pendant and phone as last reported, and " +
          "the switches.",
        method: "get",
        path: "/status/live",
        responses: { 200: json(LiveStatus, "Live status") },
      }),
      async (c) => c.json(await liveStatus(db, s, callerClientIdOf(c)), 200)
    )
    .openapi(
      createRoute({
        description:
          "One MetricKit diagnostic (crash, hang, CPU or disk-write exception) or a day of " +
          "metrics. Idempotent by id. Kept 90 days.",
        method: "post",
        middleware: [sizeLimit(MAX_DIAGNOSTIC_BYTES)] as const,
        path: "/diagnostics",
        request: {
          body: {
            content: { "application/json": { schema: DiagnosticUpload } },
            required: true,
          },
        },
        responses: {
          200: json(Stored, "Stored, or already stored"),
          413: json(ApiError, "Body too large"),
        },
      }),
      (c) => c.json({ stored: storeDiagnostic(db, c.req.valid("json")) }, 200)
    )
    .openapi(
      createRoute({
        description:
          "Diagnostics received since `since`, newest first, or the one with `id`.",
        method: "get",
        path: "/diagnostics",
        request: {
          query: z.object({
            id: z.uuid().optional(),
            kind: z.enum(diagnosticKinds).optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
            since: Instant.optional(),
          }),
        },
        responses: { 200: json(z.array(Diagnostic), "Diagnostics") },
      }),
      (c) => c.json(listDiagnostics(db, c.req.valid("query")), 200)
    )
    .openapi(
      createRoute({
        description:
          "One step the phone saw in a chain the owner relies on (a push, " +
          "playback kept quiet, the cutover). Ids, states and counts only. Idempotent " +
          "by id. Kept 14 days with the server's own.",
        method: "post",
        middleware: [sizeLimit(MAX_EVENT_BYTES)] as const,
        path: "/events",
        request: {
          body: {
            content: { "application/json": { schema: AppEvent } },
            required: true,
          },
        },
        responses: {
          200: json(Stored, "Stored, or already stored"),
          413: json(ApiError, "Body too large"),
        },
      }),
      (c) => {
        storeAppEvent(db, c.req.valid("json"));
        return c.json({ stored: true }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "The server's and the phone's events since `since`: the latest `limit`, oldest first.",
        method: "get",
        path: "/events",
        request: {
          query: z.object({
            limit: z.coerce.number().int().min(1).max(5000).default(1000),
            since: Instant,
          }),
        },
        responses: { 200: json(z.array(Event), "Events") },
      }),
      (c) => c.json(listEvents(db, c.req.valid("query")), 200)
    );
}
