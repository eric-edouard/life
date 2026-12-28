import type { Context } from "hono";

import { isOwnLife } from "../../core/platform";
import {
  VOICE_URL,
  readVoiceSecrets,
  secretOf,
} from "../../voice-server/voice-server-call";
import { liftIdleLimit } from "../connector/connector-http";

// The phone's one origin: Life's own answers `/voice/*` by forwarding it, to the voice server on loopback.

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

export function forwardToVoice(server: string, credential = voiceProxyToken) {
  const { origin } = new URL(server);
  return async (c: Context) => {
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
      const request = new Request(target.href, c.req.raw);
      request.headers.set("authorization", `Bearer ${token}`);
      const reply = await fetch(request, {
        decompress: false,
        redirect: "manual",
      });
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
