// A short-lived, single-use ElevenLabs token for the phone's instant dictation: the phone opens Scribe's
// realtime socket itself with it; the key stays on the Mac. Minted only while `dictationHeard` is `instant`
// and Scribe is allowed (transcription on, and not local-only with a speech service set): the Mac gates
// every stream. Nothing of the token is logged or kept.
import { createRoute } from "@hono/zod-openapi";
import type { Services } from "../services";
import { LiveWordsToken, liveWordsToken } from "../transcribe/index";
import { ApiError, json, router } from "./common";

export const liveWordsRoutes = ({
  config,
  db,
}: Pick<Services, "config" | "db">) =>
  router().openapi(
    createRoute({
      description:
        "A single-use ElevenLabs token for Scribe's realtime socket (`wss://api.elevenlabs.io/v1/speech-to-text/realtime" +
        "?token=…`), valid 15 minutes and spent when the socket opens. The phone streams a field's dictation with it " +
        "while his `dictationHeard` switch is `instant` and Scribe is allowed (`transcription` on, and not `local` with " +
        "a speech service set), and is refused it otherwise (503: it hears on the Mac). The ElevenLabs key never leaves " +
        "the Mac. Never stored or logged.",
      method: "post",
      path: "/live-words/token",
      responses: {
        200: json(LiveWordsToken, "The token"),
        502: json(ApiError, "ElevenLabs refused or did not answer"),
        503: json(
          ApiError,
          "Instant dictation or ElevenLabs Scribe is off: dictation is heard on the Mac"
        ),
      },
    }),
    async (c) => {
      const result = await liveWordsToken(db, config);
      if (result.kind === "off") {
        return c.json(
          { error: "transcription_off" as const, message: result.message },
          503
        );
      }
      if (result.kind === "failed") {
        return c.json(
          { error: "transcription_failed" as const, message: result.message },
          502
        );
      }
      return c.json({ token: result.token }, 200, {
        "Cache-Control": "no-store",
      });
    }
  );
