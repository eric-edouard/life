// The push relay: what an install without the app's own APNs key posts its pushes to, and every install its Android ones (the voice server's `apns.ts`
// `pushRelayPusher`), so a user's server never holds that key. Its wire is `WIRE.md`. It composes nothing itself:
// `apns-request.ts` says what each kind says, and here it
// only checks that a push is of the `RelayPush` schema (ids only, but for the Live Activity's words: the owner's
// exception of 21 and 22 Dec 2026), keeps hourly limits per phone and per caller, and signs with the key in its env.
//
// APNs production first; a token production calls bad is tried once on sandbox (`apnsPusher`), so a development
// build's token works through it too; the host that accepted a token is tried first for it after. An Android phone's token
// goes through Google's push service instead (`fcm-request.ts`), ids only: never a Live Activity's words.
//
// What it sees: the phone's push token, the push kind, its ids and its level, and for `liveActivity` the state's words
// (the ask, a step, the answer's first line, a reason, his agents' steps and titles). It keeps none of them but, in memory only,
// which APNs host last accepted each token (`apnsPusher`, bounded, gone on restart), and logs only the kind, the token's
// first 8 characters, the host that answered and its attempts, never the token whole, never an id and never a word.

import { z } from "zod";

import type { Pusher } from "./apns-request";
import { apnsPusherFrom, PUSH_TOKEN } from "./apns-request";
import { fcmPusher } from "./fcm-request";
import { GOOGLE_TOKEN, isForGoogle, RelayPush } from "./push";

/** A push is ids, or a Live Activity state's few lines, so this is generous. */
const MAX_BODY_BYTES = 4096;
/** One phone's, and one caller's, pushes an hour: enough for active primary messaging, below a flood. */
const PER_TOKEN = 1000;
const PER_IP = 6000;
const HOUR_MS = 60 * 60 * 1000;
/** Bun's own 10 s would cut off a slow Google or Apple: as long as the voice server waits (`apns.ts` `RELAY_TIMEOUT_MS`). */
const IDLE_TIMEOUT_S = 20;

type Env = Record<string, string | undefined>;

const IPV6_GROUPS = 8;
const HEX = 16;

/**
 * A caller as its hourly limit counts it: an IPv6 address by its /64, which one subscriber holds and can rotate within;
 * an IPv4 one (mapped ones included) as is. The web relay keys its sources the same way (`sni.ts`); a relay deploys
 * alone, so each keeps its own copy.
 */
export const callerKeyOf = (ip: string): string => {
  if (!ip.includes(":") || ip.includes(".")) {
    return ip.slice(ip.lastIndexOf(":") + 1);
  }
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array.from(
    { length: IPV6_GROUPS - left.length - right.length },
    () => "0"
  );
  const prefix = [...left, ...zeros, ...right]
    .slice(0, IPV6_GROUPS / 2)
    .map((group) => Number.parseInt(group, HEX).toString(HEX));
  return `${prefix.join(":")}::/64`;
};
const responseOf = (
  body: object,
  status: number,
  headers?: Record<string, string>
) => Response.json(body, { headers, status });
const badRequest = () => responseOf({ reason: "BadRequest" }, 400);

/** What a caller may post: the two keys and nothing else, the push as `push.ts` has it and a token's shape, Google's only
 * for a push that may go through Google. */
const Body = z
  .object({
    push: RelayPush,
    token: z.union([
      z.string().regex(PUSH_TOKEN),
      z.string().regex(GOOGLE_TOKEN),
    ]),
  })
  .strict()
  .refine(({ push, token }) => !GOOGLE_TOKEN.test(token) || isForGoogle(push));

/** The pusher from the relay's env, by whose token it is: the app's own APNs key and its topic (the app's bundle id), and
 * Google's sending key. Thrown at start when one is missing, so a release without it is put back. */
const pusherIn = (env: Env): Pusher => {
  const apple = env.APNS_TOPIC
    ? apnsPusherFrom(env, "production", env.APNS_TOPIC)
    : undefined;
  const account = env.FCM_SERVICE_ACCOUNT ?? "";
  if (!apple || account === "") {
    throw new Error(
      "The push relay needs APNS_KEY_ID, APNS_PRIVATE_KEY, APNS_TEAM_ID, APNS_TOPIC and FCM_SERVICE_ACCOUNT."
    );
  }
  const google = fcmPusher(account);
  return (token, push) =>
    (GOOGLE_TOKEN.test(token) ? google : apple)(token, push);
};

/** The most keys one counter holds: past it, the hours that passed go, then the oldest window. */
const MAX_COUNTED = 10_000;

/**
 * Hourly counts per key, at most `max` keys: counting a new key past that drops the keys whose hour passed, then the
 * one whose hour began first, so memory stays bounded whatever arrives.
 */
export function hourlyCounter(max: number) {
  // A Map keeps insertion order: a key's window starts by re-inserting it, so the first key is the oldest window.
  const counts = new Map<string, { at: number; n: number }>();
  const makeRoom = (now: number) => {
    for (const [key, count] of counts) {
      if (now - count.at >= HOUR_MS) {
        counts.delete(key);
      }
    }
    for (const key of counts.keys()) {
      if (counts.size < max) {
        break;
      }
      counts.delete(key);
    }
  };
  return {
    /** Counts one for `key`, and whether it is past `limit` this hour. */
    isOver(key: string, limit: number, now: number) {
      const before = counts.get(key);
      if (before && now - before.at < HOUR_MS) {
        before.n += 1;
        return before.n > limit;
      }
      counts.delete(key);
      if (counts.size >= max) {
        makeRoom(now);
      }
      counts.set(key, { at: now, n: 1 });
      return false;
    },
    get size() {
      return counts.size;
    },
  };
}

/** The relay's `fetch`: `POST /push` with `{token, push}`, `GET /health` for Fly's check, nothing else. */
export function pushRelayOf(env: Env, pusher: Pusher = pusherIn(env)) {
  // ponytail: counters per machine, reset hourly; a shared store if the relay ever runs several.
  // Callers and phones each have their own counters, so a flood of made-up tokens can never push a caller's count out.
  const callers = hourlyCounter(MAX_COUNTED);
  const phones = hourlyCounter(MAX_COUNTED);

  /** The push a caller sent, or the answer refusing it: ids only, `{token, push}`, 4 KB at most. */
  const pushIn = async (
    request: Request
  ): Promise<{ push: RelayPush; token: string } | Response> => {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return responseOf({ reason: "PayloadTooLarge" }, 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return badRequest();
    }
    const taken = Body.safeParse(body);
    return taken.success ? taken.data : badRequest();
  };

  /** Sends it with the app's key, and answers as its push service did. */
  const forward = async (push: RelayPush, token: string) => {
    // Never the token whole, never an id.
    const about = `${push.kind} ${token.slice(0, 8)}`;
    try {
      const answer = await pusher(token, push);
      console.log(
        `${about} ${answer.status} ${answer.host ?? "?"} x${answer.attempts ?? 1}`
      );
      return new Response(answer.body, {
        headers: answer.apnsId ? { "apns-id": answer.apnsId } : {},
        status: answer.status,
      });
    } catch (error) {
      console.log(`${about} failed ${String(error)}`);
      return responseOf(
        {
          reason: GOOGLE_TOKEN.test(token)
            ? "GoogleUnreachable"
            : "APNsUnreachable",
        },
        502
      );
    }
  };

  return async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/health" && request.method === "GET") {
      return new Response("ok");
    }
    if (pathname !== "/push" || request.method !== "POST") {
      return new Response("not found", { status: 404 });
    }
    const now = Date.now();
    // Fly's proxy, since the socket's address is Fly's own; a request it did not stamp has no caller to hold.
    const caller = request.headers.get("fly-client-ip");
    if (!caller) {
      return badRequest();
    }
    const tooMany = responseOf({ reason: "TooManyRequests" }, 429);
    if (callers.isOver(callerKeyOf(caller), PER_IP, now)) {
      return tooMany;
    }
    const taken = await pushIn(request);
    if (taken instanceof Response) {
      return taken;
    }
    return phones.isOver(taken.token, PER_TOKEN, now)
      ? tooMany
      : await forward(taken.push, taken.token);
  };
}

if (import.meta.main) {
  Bun.serve({
    fetch: pushRelayOf(process.env),
    idleTimeout: IDLE_TIMEOUT_S,
    maxRequestBodySize: MAX_BODY_BYTES,
    port: Number(process.env.PORT ?? 8080),
  });
}
