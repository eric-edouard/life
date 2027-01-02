import { Hono } from "hono";

import { notDone } from "../../core/refused";
import {
  isValidPcmBase64,
  LiveVoiceEndRequest,
  LiveVoiceInputRequest,
  LiveVoiceKeyRequest,
  LiveVoiceScreenRequest,
} from "../../wire/live-voice";
import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { changeSetting } from "../settings/settings-gate";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { addLiveVoiceKey, removeLiveVoiceKey } from "./live-voice/change-key";
import {
  createLiveVoiceManager,
  type LiveVoiceManager,
} from "./live-voice/live-voice-conversation";
import { jsonBodyLimit, jsonPost } from "./owner-route-helpers";

// Live voice routes (`plan/2026-12-29-live-voice.md`): owner's paired phone or Mac app over the Mac link only.

const NO_CONTENT = 204;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const BAD_GATEWAY = 502;
const INPUT_BODY_BYTES = 128 * 1024;
const SCREEN_BODY_BYTES = 16 * 1024;
const KEY_BODY_BYTES = 4 * 1024;
const END_BODY_BYTES = 4 * 1024;
const CONVERSATION_ID_RE = /^lv_[0-9a-f]{12}$/;
const VOICE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

/** `GET /live-voice`, `GET /live-voice/conversation`, `POST /live-voice/input`, `POST /live-voice/screen`, `POST /live-voice/end`, `POST /live-voice/key`, `GET /live-voice/voices`, `GET /live-voice/voices/:id/sample`. */
export const liveVoiceRoutes = (
  manager: LiveVoiceManager = createLiveVoiceManager()
): Hono<Admitted> => {
  const phoneOrMac = requireOwnerRoute("phoneOrMac", { macLink: true });
  return new Hono<Admitted>()
    .get("/live-voice", phoneOrMac, () => {
      const info = manager.info();
      if (info === null) {
        return new Response(null, { headers: HEADERS, status: NO_CONTENT });
      }
      return Response.json(info, { headers: HEADERS });
    })
    .get("/live-voice/conversation", phoneOrMac, (c) => {
      liftIdleLimit(c);
      const { clientId, expiresAt } = c.get("auth");
      const greetsParam = c.req.query("greets");
      const greets = greetsParam === "1" || greetsParam === "true";
      const resume = c.req.query("resume");
      if (resume !== undefined && !CONVERSATION_ID_RE.test(resume)) {
        return text("invalid conversation", BAD_REQUEST);
      }
      const conv = manager.open({ clientId, expiresAt }, greets, resume);
      c.req.raw.signal.addEventListener("abort", conv.detach, { once: true });
      return new Response(conv.body, {
        headers: {
          ...HEADERS,
          "cache-control": "no-store",
          "content-type": "application/x-ndjson; charset=utf-8",
        },
      });
    })
    .post(
      "/live-voice/input",
      phoneOrMac,
      jsonBodyLimit(INPUT_BODY_BYTES),
      jsonPost(LiveVoiceInputRequest, "invalid input", (data, c) => {
        if (data.pcm !== undefined && !isValidPcmBase64(data.pcm)) {
          return text("invalid pcm", BAD_REQUEST);
        }
        const { clientId, expiresAt } = c.get("auth");
        const taken = manager.input({ clientId, expiresAt }, data);
        return taken === "ended"
          ? text("conversation ended", CONFLICT)
          : { taken };
      })
    )
    .post(
      "/live-voice/screen",
      phoneOrMac,
      jsonBodyLimit(SCREEN_BODY_BYTES),
      jsonPost(LiveVoiceScreenRequest, "invalid screen", (data, c) =>
        manager.screen(c.get("auth").clientId, data)
          ? new Response(null, { headers: HEADERS, status: NO_CONTENT })
          : text("conversation ended", CONFLICT)
      )
    )
    .post(
      "/live-voice/end",
      phoneOrMac,
      jsonBodyLimit(END_BODY_BYTES),
      jsonPost(LiveVoiceEndRequest, "invalid end request", (data, c) => {
        manager.end(c.get("auth").clientId, data);
        return new Response(null, { headers: HEADERS, status: NO_CONTENT });
      })
    )
    .post(
      "/live-voice/key",
      phoneOrMac,
      jsonBodyLimit(KEY_BODY_BYTES),
      jsonPost(
        LiveVoiceKeyRequest,
        notDone("that is not a key.").message,
        async ({ key, provider }) => {
          if (key === null) {
            removeLiveVoiceKey(provider);
          } else {
            const { isFirst } = await addLiveVoiceKey(provider, key);
            // He adds a key to talk with that voice. One he replaces changes nothing else.
            if (isFirst) {
              await changeSetting(
                [{ key: "liveVoice.provider", value: provider }],
                "added its key",
                "tap"
              );
            }
          }
          return new Response(null, { headers: HEADERS, status: NO_CONTENT });
        },
        { secretsOf: (b) => (b.key === null ? [] : [b.key]) }
      )
    )
    .get("/live-voice/voices", phoneOrMac, async () => {
      if (manager.info() === null) {
        return text("live voice is turned off", CONFLICT);
      }
      try {
        const result = await manager.voices();
        return Response.json(result, { headers: HEADERS });
      } catch {
        return text("could not load voices", BAD_GATEWAY);
      }
    })
    .get("/live-voice/voices/:id/sample", phoneOrMac, async (c) => {
      if (manager.info() === null) {
        return text("live voice is turned off", CONFLICT);
      }
      const voiceId = c.req.param("id");
      if (!VOICE_ID_RE.test(voiceId)) {
        return text("invalid voice id", BAD_REQUEST);
      }
      try {
        const wav = await manager.sample(voiceId);
        return new Response(Buffer.from(wav), {
          headers: {
            ...HEADERS,
            "cache-control": "no-store",
            "content-type": "audio/wav",
          },
        });
      } catch {
        return text("could not load voice sample", BAD_GATEWAY);
      }
    });
};
