import { createRoute, z } from "@hono/zod-openapi";

import {
  confirmOwnerVoiceTurn,
  exactOwnerVoiceCandidates,
  OWNER_VOICE_REFUSAL_REASONS,
  ownerVoiceCandidates,
  ownerVoiceClip,
} from "../naming/index";
import type { Services } from "../services";
import { ownerVoiceSetup } from "../speakers/index";
import {
  decodeOggWav,
  readWakeSeedStatus,
  saveWakeSeed,
  WAKE_SEED_CONSENT_HEADER,
  WAKE_SEED_CONSENT_VALUE,
} from "../wake/index";
import {
  ApiError,
  json,
  notFound,
  ShortOggBody,
  shortOggSecondsOf,
  sizeLimit,
  router,
} from "./common";

const result = json(
  z
    .object({
      exemplars: z.int().min(0),
      state: z.enum(["ready", "needed", "unavailable", "retry", "busy"]),
      takesRecordings: z.literal(false).optional().openapi({
        description:
          "false where the voice can't be learned from a recording, only from turns already heard",
      }),
    })
    .openapi("OwnerVoice"),
  "Owner evidence for the current local speaker model"
);

const TurnRef = z.object({
  jobId: z.uuid(),
  turnIndex: z.int().min(0),
});

const TurnIndexQuery = z.coerce.number().int().min(0);

const CandidatesBody = z
  .object({
    exact: z.boolean().optional(),
    turns: z.array(TurnRef).max(500),
  })
  .refine((body) => !(body.exact === true && body.turns.length > 50), {
    message: "exact lookup accepts at most 50 turns",
    path: ["turns"],
  });

const ConfirmBody = TurnRef.extend({
  end: z.number().min(0),
  start: z.number().min(0),
});

const OwnerVoiceWord = z
  .object({
    end: z.number(),
    start: z.number(),
    text: z.string(),
  })
  .openapi("OwnerVoiceWord");

const OwnerVoiceCandidate = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    end: z.number(),
    jobId: z.uuid(),
    start: z.number(),
    turnIndex: z.int().min(0),
    words: z.array(OwnerVoiceWord),
  })
  .openapi("OwnerVoiceCandidate");

const candidatesResult = json(
  z
    .object({
      candidates: z.array(OwnerVoiceCandidate),
      unavailable: z
        .array(TurnRef.extend({ reason: z.enum(OWNER_VOICE_REFUSAL_REASONS) }))
        .optional(),
    })
    .openapi("OwnerVoiceCandidates"),
  "Validated candidate turns the owner can hear and confirm"
);

const confirmResult = json(
  z
    .object({
      reason: z.enum(OWNER_VOICE_REFUSAL_REASONS).nullable(),
      state: z.enum(["added", "refused"]),
    })
    .openapi("OwnerVoiceConfirm"),
  "Outcome of confirming a turn as the owner's voice"
);

const wakeSeedResult = json(
  z
    .object({
      count: z.int().min(0),
      state: z.enum(["ready", "needed", "unavailable", "retry"]),
      target: z.int().min(1),
    })
    .openapi("WakeSeeds"),
  "Local wake-word personalization seed clips on this computer"
);

export function ownerVoiceRoutes({
  audio,
  config,
  db,
  queue,
  speakerUpkeep,
}: Services) {
  const enroll = ownerVoiceSetup(db, config, () => speakerUpkeep.soon());
  const setup = async (...args: Parameters<typeof enroll>) => ({
    ...(await enroll(...args)),
    ...(config.IDENTITY_TRANSCRIPTION === "off" && {
      takesRecordings: false as const,
    }),
  });
  return router()
    .openapi(
      createRoute({
        method: "get",
        path: "/owner-voice",
        responses: { 200: result },
      }),
      async (c) => c.json(await setup(c.req.raw.signal), 200)
    )
    .openapi(
      createRoute({
        description:
          "Save an owner reference from a confirmed Ogg Opus recording of 8 to 20 seconds. Adds a sample when the owner already has evidence; an identical retry adds nothing. Audio is processed locally and discarded.",
        method: "post",
        middleware: [sizeLimit(1024 * 1024)] as const,
        path: "/owner-voice",
        request: { body: ShortOggBody },
        responses: { 200: result, 413: json(ApiError, "Over 1 MiB") },
      }),
      async (c) => {
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const seconds = shortOggSecondsOf(bytes);
        if (
          c.req.header("content-type")?.split(";")[0] !== "audio/ogg" ||
          seconds === null ||
          seconds < 8 ||
          seconds > 20
        ) {
          return c.json({ exemplars: 0, state: "retry" as const }, 200);
        }
        return c.json(await setup(c.req.raw.signal, bytes), 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "Validate candidate turns (missed wakes joined with recent uncertain-owner turns of the last 30 days), ranked by recency then length, capped at 2 per conversation and 8 total. With exact: true (up to 50 turns), evaluates only the requested turns with no recent-guess union or caps and also returns definitively ineligible turns, each with its reason, in unavailable (leaving transient or budget-exhausted turns unlisted). Playable via GET /transcripts/{jobId}/audio.",
        method: "post",
        path: "/owner-voice/candidates",
        request: {
          body: {
            content: {
              "application/json": {
                schema: CandidatesBody,
              },
            },
            required: true,
          },
        },
        responses: { 200: candidatesResult },
      }),
      async (c) => {
        const { exact = false, turns } = c.req.valid("json");
        if (exact) {
          return c.json(
            await exactOwnerVoiceCandidates(
              { audio, config, db },
              turns,
              c.req.raw.signal
            ),
            200
          );
        }
        const candidates = await ownerVoiceCandidates(
          { audio, config, db },
          turns,
          c.req.raw.signal
        );
        return c.json({ candidates }, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "The clip of one turn that an exact candidate lookup offers, and nothing else of its recording: the server works out the range. 16 kHz mono 16-bit WAV in base64, because macOS 14 plays no Ogg Opus. 404 for a turn it would not offer.",
        method: "get",
        path: "/owner-voice/clip",
        request: { query: TurnRef.extend({ turnIndex: TurnIndexQuery }) },
        responses: {
          200: json(
            z.object({ wav: z.string() }).openapi("OwnerVoiceClip"),
            "The offered clip"
          ),
          404: notFound,
        },
      }),
      async (c) => {
        const clip = await ownerVoiceClip(
          { audio, config, db },
          c.req.valid("query"),
          c.req.raw.signal
        );
        const wav =
          clip && (await decodeOggWav(clip.ogg, clip.start, clip.seconds));
        return wav
          ? c.json({ wav: wav.toString("base64") }, 200)
          : c.json(
              { error: "not_found" as const, message: "no such clip" },
              404
            );
      }
    )
    .openapi(
      createRoute({
        description:
          "Confirm a clean single-speaker clip as the owner's voice. Revalidates every rule, derives the clean range (matching the caller's start/end within 50 ms or recomputing), re-embeds locally through /embed-ranges if needed, writes the owner's per-turn answer and evidence, and schedules upkeep.",
        method: "post",
        path: "/owner-voice/confirm",
        request: {
          body: {
            content: { "application/json": { schema: ConfirmBody } },
            required: true,
          },
        },
        responses: { 200: confirmResult },
      }),
      async (c) => {
        const ref = c.req.valid("json");
        const outcome = await confirmOwnerVoiceTurn(
          { audio, config, db, queue, speakerUpkeep },
          ref,
          c.req.raw.signal
        );
        return c.json(outcome, 200);
      }
    )
    .openapi(
      createRoute({
        description:
          "Read whether local 'Hey Life' wake-word seed clips have been recorded on this computer.",
        method: "get",
        path: "/owner-voice/wake-seeds",
        responses: { 200: wakeSeedResult },
      }),
      (c) => c.json(readWakeSeedStatus(), 200)
    )
    .openapi(
      createRoute({
        description:
          "Store an explicitly consented Ogg Opus recording (3–20 s) of the owner saying 'Hey Life' locally on this computer to seed wake-word personalization. Requires X-Wake-Seed-Consent: local-retain.",
        method: "post",
        middleware: [sizeLimit(1024 * 1024)] as const,
        path: "/owner-voice/wake-seeds",
        request: { body: ShortOggBody },
        responses: {
          200: wakeSeedResult,
          400: json(ApiError, "Explicit local retention consent required"),
          413: json(ApiError, "Over 1 MiB"),
        },
      }),
      async (c) => {
        if (
          c.req.header(WAKE_SEED_CONSENT_HEADER)?.trim() !==
          WAKE_SEED_CONSENT_VALUE
        ) {
          return c.json(
            {
              error: "invalid_request" as const,
              message:
                "Explicit local retention consent (X-Wake-Seed-Consent: local-retain) is required.",
            },
            400
          );
        }
        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const seconds = shortOggSecondsOf(bytes);
        if (
          c.req.header("content-type")?.split(";")[0] !== "audio/ogg" ||
          seconds === null ||
          seconds < 3 ||
          seconds > 20
        ) {
          const current = readWakeSeedStatus();
          return c.json({ ...current, state: "retry" as const }, 200);
        }
        return c.json(await saveWakeSeed(bytes), 200);
      }
    );
}
