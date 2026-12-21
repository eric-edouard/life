import type { Context } from "hono";
import { z } from "zod";

import { recordOwnerSpeakerAnswer } from "../../sources/voice-server/owner-speaker-answers";

// The phone's one origin: Life's own answers `/voice/*` by forwarding it, as it came, to the voice server on loopback.

/** The voice server's speaker map: on the Mac only, never on Life's origin (Life serves no page). */
const MAP = /^\/voices(\/|$)/i;
const TRANSCRIPT_SPEAKER = /^\/transcripts\/([^/]+)\/speakers\/[^/]+$/;

const ConfirmBody = z.object({
  jobId: z.string().min(1),
  turnIndex: z.number().int().min(0).optional(),
});
const SpeakerBody = z.object({
  target: z.object({ kind: z.string().optional() }).optional(),
  turnIndex: z.number().int().min(0).optional(),
});
const NamingAnswerBody = z.object({
  answer: z.object({ kind: z.string().optional() }).optional(),
  voices: z.array(z.object({ jobId: z.string().min(1) })),
});

/**
 * Records owner speaker confirmations forwarded to the voice server before they hit the feed,
 * so a manual confirmation never releases a held wake span in `hear-wake-words.ts`.
 * Only clones tiny JSON confirmation routes; never touches audio uploads or other paths.
 */
async function noteForwardedOwnerAnswer(
  method: string,
  normalizedPath: string,
  req: Request
): Promise<void> {
  try {
    if (method === "POST" && normalizedPath === "/owner-voice/confirm") {
      const parsed = ConfirmBody.safeParse(await req.clone().json());
      if (parsed.success) {
        recordOwnerSpeakerAnswer(parsed.data.jobId, parsed.data.turnIndex);
      }
      return;
    }
    if (method === "PUT") {
      const match = TRANSCRIPT_SPEAKER.exec(normalizedPath);
      const rawJobId = match?.[1];
      if (rawJobId === undefined || rawJobId === "") {
        return;
      }
      const jobId = decodeURIComponent(rawJobId);
      const parsed = SpeakerBody.safeParse(
        await req
          .clone()
          .json()
          .catch(() => ({}))
      );
      const kind = parsed.success ? parsed.data.target?.kind : undefined;
      if (kind === "unknown" || kind === "media") {
        return;
      }
      recordOwnerSpeakerAnswer(
        jobId,
        parsed.success ? parsed.data.turnIndex : undefined
      );
      return;
    }
    if (method === "POST" && normalizedPath === "/naming-queue/answer") {
      const parsed = NamingAnswerBody.safeParse(await req.clone().json());
      const kind = parsed.success ? parsed.data.answer?.kind : undefined;
      if (parsed.success && (kind === "confirm" || kind === "assign")) {
        for (const v of parsed.data.voices) {
          recordOwnerSpeakerAnswer(v.jobId);
        }
      }
    }
  } catch {
    // Malformed body is left to the voice server to reject; never break forwarding.
  }
}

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
  return async (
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
    const normalized = normalizedPathOf(decoded);
    if (normalized !== null) {
      await noteForwardedOwnerAnswer(c.req.method, normalized, c.req.raw);
    }
    // No limit here: the voice server bounds its own requests (its idle limit), so the forward lasts no longer.
    c.env?.timeout?.(c.req.raw, 0);
    return fetch(new Request(target.href, c.req.raw), {
      decompress: false,
      redirect: "manual",
    }).catch(() => new Response("The voice server is off.", { status: 502 }));
  };
}
