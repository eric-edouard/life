import type { Context } from "hono";
import { z } from "zod";

import { isLocalHelper } from "../../core/local-http";
import { isOwnLife } from "../../core/platform";
import { recordPairedPhonePushToken } from "../../phone-push/phone-push-tokens";
import { flushPendingPushClears } from "../../phone-push/voice-server-push";
import {
  VOICE_URL,
  readVoiceSecrets,
  secretOf,
} from "../../voice-server/voice-server-call";
import { liftIdleLimit } from "../connector/connector-http";
import type { Admitted } from "./auth";

// The owner apps’ one origin: Life's own answers `/voice/*` by forwarding it, to the voice server on loopback.

/** The voice server's speaker map: on the Mac only, never on Life's origin (Life serves no page). */
const MAP = /^\/voices(\/|$)/i;

/** Collapses repeated slashes (and `\`) and refuses `.` or `..` traversal segments (`null`). */
function normalizedPathOf(path: string): string | null {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "") {
      continue;
    }
    if (segment === "." || segment === "..") {
      return null;
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function isBlockedDecoded(path: string): boolean {
  const normalized = normalizedPathOf(path);
  return normalized === null || MAP.test(normalized);
}

function isBlockedEncoded(raw: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return true;
  }
  return isBlockedDecoded(decoded);
}

/** Only the installed connector may use the host credential, only at the managed address. */
export function voiceProxyToken(server: string) {
  return server === VOICE_URL && isOwnLife()
    ? secretOf(readVoiceSecrets(), "voiceProxyToken")
    : undefined;
}

/** Caller's verified OAuth pairing id, set by Life's proxy on every forwarded voice request. */
export const VOICE_CLIENT_ID_HEADER = "x-life-client-id";

// Only the fields the shared Pendant screen reads. Strip additions even inside a turn.
const PendantReport = z.object({
  pendant: z
    .object({
      batteryPercent: z.number().nullable(),
      charging: z.string().nullable(),
      connection: z.string(),
      knownAt: z.string(),
      linkedPlatform: z.enum(["ios", "android", "unknown"]),
      recording: z.string(),
      recordingKnownAt: z.string(),
    })
    .nullable(),
});
const LatestTurns = z.object({
  passages: z.array(
    z.object({
      durationSeconds: z.number().optional(),
      jobId: z.string(),
      startAt: z.string(),
      turns: z.array(
        z.object({
          speaker: z.object({
            isMedia: z.boolean().optional(),
            isOwner: z.boolean(),
            name: z.string().nullable(),
            state: z.string(),
            voice: z.string(),
          }),
          text: z.string(),
          turnIndex: z.number(),
        })
      ),
      voices: z.string(),
    })
  ),
  wordless: z.object({
    blockedBy: z.string().nullable(),
    gatheringSeconds: z.number(),
    gaveUpSeconds: z.number(),
    queuedSeconds: z.number(),
    waitingSince: z.string().nullable(),
    writingSeconds: z.number(),
  }),
});

export function forwardToVoice(server: string, credential = voiceProxyToken) {
  const base = new URL(server);
  const { origin } = base;
  const direct = isLocalHelper(base) ? { proxy: false as const } : {};
  return async (c: Context<Admitted>) => {
    const { pathname, search } = new URL(c.req.url);
    if (!pathname.startsWith("/voice/")) {
      return c.notFound();
    }
    const path = pathname.slice("/voice".length);
    const decoded = c.req.path.slice("/voice".length) || "/";
    const target = new URL(`${server}${path}${search}`);
    // The map is tested after decoding, collapsing repeated slashes and rejecting traversal on both the decoded route
    // path and the raw/resolved target path (`/voice//voices`, `/voice/%2fvoices`, `/voice/%76oices`, `/voice/\voices`).
    if (
      target.origin !== origin ||
      isBlockedDecoded(decoded) ||
      isBlockedEncoded(path) ||
      isBlockedEncoded(target.pathname)
    ) {
      return c.notFound();
    }
    // No limit here: the voice server bounds its own requests (its idle limit), so the forward lasts no longer.
    liftIdleLimit(c);
    const unavailable = () =>
      new Response("Voice unavailable", { status: 502 });
    try {
      const token = credential(server);
      if (token === undefined || token === "") return unavailable();
      const clientId = c.get("auth").clientId.trim();
      const read = c.get("macVoiceRead");
      if (read) {
        const reply = await fetch(`${server}${read}`, {
          headers: {
            authorization: `Bearer ${token}`,
            ...(clientId ? { [VOICE_CLIENT_ID_HEADER]: clientId } : {}),
          },
          ...direct,
          redirect: "manual",
          signal: AbortSignal.timeout(8000),
        });
        if (reply.status !== 200) {
          await reply.body?.cancel();
          return unavailable();
        }
        const schema = read === "/status/live" ? PendantReport : LatestTurns;
        const body = JSON.stringify(schema.parse(await reply.json()));
        if (body.includes(token)) return unavailable();
        return new Response(body, {
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json",
          },
        });
      }
      const isPushTokenPut =
        c.req.method === "PUT" &&
        normalizedPathOf(decoded) === "/notifications/push-token" &&
        clientId !== "";
      let pushTokenBody: string | undefined;
      if (isPushTokenPut) {
        await flushPendingPushClears();
        pushTokenBody = await c.req.text();
      }
      const request = isPushTokenPut
        ? new Request(target.href, {
            body: pushTokenBody,
            headers: c.req.raw.headers,
            method: "PUT",
          })
        : new Request(target.href, c.req.raw);
      request.headers.set("authorization", `Bearer ${token}`);
      if (clientId) {
        request.headers.set(VOICE_CLIENT_ID_HEADER, clientId);
      } else {
        request.headers.delete(VOICE_CLIENT_ID_HEADER);
      }
      const reply = await fetch(request, {
        decompress: false,
        ...direct,
        redirect: "manual",
      });
      if (
        isPushTokenPut &&
        reply.status === 200 &&
        pushTokenBody !== undefined
      ) {
        try {
          const parsed = z
            .object({ token: z.string().min(1) })
            .safeParse(JSON.parse(pushTokenBody));
          if (parsed.success) {
            recordPairedPhonePushToken(clientId, parsed.data.token);
          }
        } catch {
          // Malformed JSON would already have been rejected by the voice server.
        }
      }
      if (
        [401, 403].includes(reply.status) ||
        (reply.status >= 300 && reply.status < 400 && reply.status !== 304)
      ) {
        await reply.body?.cancel();
        return unavailable();
      }
      const headers = new Headers();
      for (const name of [
        "content-type",
        "content-length",
        "content-encoding",
        "content-range",
        "etag",
        "x-wake-threshold",
        "x-wake-model-name",
        "retry-after",
        "cache-control",
        "accept-ranges",
        "content-disposition",
      ]) {
        const value = reply.headers.get(name);
        if (value !== null && !value.includes(token)) headers.set(name, value);
      }
      return new Response(reply.body, { status: reply.status, headers });
    } catch {
      return unavailable();
    }
  };
}
