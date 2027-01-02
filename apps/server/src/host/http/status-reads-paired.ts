import { Hono } from "hono";
import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  threadEntriesShownOf,
} from "../../agent-service-reads/thread-reads";
import { sha256Hex } from "../../core/hash";
import { isAbortError } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { same } from "../../core/secret";
import { thrownErrorOf } from "../../core/thrown-error";
import { deletionsNow } from "../../memory/corrections/corrections";
import { activityAnswerLineOf } from "../../phone-push/voice-server-push";
import {
  readVoiceSecrets,
  secretOf,
} from "../../voice-server/voice-server-call";
import type {
  NetworkSignIn,
  signInToNetwork,
} from "../bridges/network-sign-in";
import {
  ActivityAttempt,
  recordActivityAttempt,
  recordActivityDeletion,
} from "../connector/activity-binding";
import {
  HEADERS,
  ndjsonStreamResponse,
  text,
} from "../connector/connector-http";
import { localAdmission } from "../connector/local-key";
import {
  isPairedPhoneClient,
  isPairedToken,
  withOAuthState,
} from "../connector/oauth-store";
import type { SetupAsk } from "./web-address";
import { answerSetupAsk } from "./web-address";

const BEARER = /^Bearer /;

/** Constant-time bearer check against voice's dedicated `pairedPhoneCheckToken` (never `localKey`). */
function defaultPairedPhoneCheckRefusal(
  req: Request
): Promise<Response | null> {
  const expected = secretOf(readVoiceSecrets(), "pairedPhoneCheckToken");
  const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
  return Promise.resolve(
    expected !== undefined && expected !== "" && same(given, expected)
      ? null
      : text("local only", 401)
  );
}

export function createPairedPhoneRoutes(opts: {
  isBeforeBoundary: () => boolean;
  pairedPhoneCheck: {
    isPaired?: (clientId: string) => boolean;
    refusal?: (req: Request) => Promise<Response | null>;
  };
  port: number;
}) {
  const { isBeforeBoundary, pairedPhoneCheck, port } = opts;
  const pairedAdmit = localAdmission(
    port,
    pairedPhoneCheck.refusal ?? defaultPairedPhoneCheckRefusal
  );
  const isPairedPhone = pairedPhoneCheck.isPaired ?? isPairedPhoneClient;
  return (
    new Hono()
      .use(
        "*",
        async (c, next) => (await pairedAdmit(c.req.raw)) ?? (await next())
      )
      .post("/dismiss/:askId", (c) => {
        if (isBeforeBoundary()) return text("update in progress", 503);
        const id = z.uuid().safeParse(c.req.param("askId"));
        if (!id.success) return text("invalid activity", 400);
        try {
          withOAuthState(() => ({ result: recordActivityDeletion(id.data) }));
          return new Response(null, { status: 204, headers: HEADERS });
        } catch {
          return text("activity delivery unavailable", 503);
        }
      })
      .post("/:clientId", async (c) => {
        if (isBeforeBoundary()) return text("update in progress", 503);
        const clientId = c.req.param("clientId");
        const parsed = ActivityAttempt.safeParse(
          await c.req.json<unknown>().catch(() => null)
        );
        if (!parsed.success) return text("not an activity destination", 400);
        try {
          return withOAuthState((s) => {
            const pairingId = s.grants?.[clientId]?.id;
            const paired = isPairedToken(
              clientId,
              { phone: true, pairingId },
              s
            );
            const { entry, askId, dismiss, answerDigest } = parsed.data;
            if (paired && entry !== undefined && !dismiss) {
              // A late token can arrive after the host has closed its delivery cursor.
              const visible = readAgentServiceStore(
                (db) => {
                  const shown = threadEntriesShownOf(db, [entry])[0];
                  const gone = deletionsNow().refs;
                  if (!shown || isGoneOf(gone, shown.entry)) return false;
                  if (answerDigest === undefined) return true;
                  const { reply } = shown;
                  if (!reply || isGoneOf(gone, reply)) return false;
                  const line = activityAnswerLineOf(reply.answer ?? "");
                  return line !== undefined && sha256Hex(line) === answerDigest;
                },
                null,
                true
              );
              if (visible.state !== "ok" || visible.value === null)
                return { result: text("activity entry unavailable", 503) };
              if (!visible.value) recordActivityDeletion(askId);
            }
            const binding = paired
              ? recordActivityAttempt(clientId, pairingId, parsed.data)
              : undefined;
            return {
              result: Response.json(
                { paired, ...binding },
                { headers: HEADERS }
              ),
            };
          });
        } catch {
          return text("activity delivery unavailable", 503);
        }
      })
      // Older voice workers treat the former GET as permission to send readable activity content.
      .get("/status/:clientId", (c) =>
        Response.json(
          { paired: isPairedPhone(c.req.param("clientId")) },
          { headers: HEADERS }
        )
      )
  );
}

/**
 * Streams a local messaging sign-in step as NDJSON (`{"stage":…}` lines followed by the final reply or `{"error":…}`).
 * Aborts the underlying bridge operation immediately when the client disconnects or cancels the response stream.
 */
export function signInLines(
  input: z.infer<typeof NetworkSignIn>,
  signIn: typeof signInToNetwork,
  requestSignal: AbortSignal
): Response {
  return ndjsonStreamResponse(
    async (send, signal) => {
      const reply = await signIn(input, undefined, undefined, {
        onStage: (stage) => send({ stage }),
        signal,
      });
      send(reply);
    },
    {
      onError: (e) => {
        if (isAbortError(e)) {
          return undefined;
        }
        return e instanceof Refused
          ? e.message
          : notDone("Life couldn't sign in right now.").message;
      },
      signal: requestSignal,
    }
  );
}

/**
 * A setup ask's answer as JSON lines: one per stage as it passes, then the answer's (or `{"error":…}`). A caller that
 * hangs up only stops the lines: the ask runs on, and no write to the closed stream throws.
 */
export function setupLines(ask: SetupAsk) {
  return ndjsonStreamResponse(
    async (send) => {
      const answer = await answerSetupAsk(ask, (stage) => send({ stage }));
      send(answer);
    },
    { onError: (e) => thrownErrorOf(e).message }
  );
}
