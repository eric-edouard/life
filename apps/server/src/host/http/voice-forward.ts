import type { Context } from "hono";

// The phone's one origin: Life's own answers `/voice/*` by forwarding it, as it came, to the voice server on loopback.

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

/**
 * Forwards a `/voice/…` request to `server` (the `voice.url` setting or `VOICE_URL`) without the prefix, its body and answer
 * streamed: the voice server's own tokens are its only auth, so nothing is added or checked here. No time limit, for
 * its long polls; 502 when it is off.
 */
export function forwardToVoice(server: string) {
  const { origin } = new URL(server);
  return (
    c: Context<{ Bindings: { timeout?: (req: Request, s: number) => void } }>
  ) => {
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
    c.env?.timeout?.(c.req.raw, 0);
    return fetch(new Request(target.href, c.req.raw), {
      decompress: false,
      redirect: "manual",
    }).catch(() => new Response("The voice server is off.", { status: 502 }));
  };
}
