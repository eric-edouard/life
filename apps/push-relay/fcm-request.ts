// One push to an Android phone, through Google's push service (Firebase Cloud Messaging, HTTP v1): the relay's alone, which
// holds the sending key, so no install ever does. It carries the push as Life sent it, a kind, a level and opaque ids, and
// not even an alert's fixed words: the phone wakes, reads the words from his computer, and writes the notification itself.
// It stops when Life's notifications are turned off on that phone, its pairing ends or the app is removed (SECURITY.md,
// "What leaves the Mac").

import { createPrivateKey, sign } from "node:crypto";

import { z } from "zod";

import type { Pusher, PushResponse } from "./apns-request";
import type { GooglePush, RelayPush } from "./push";
import { isForGoogle } from "./push";

const SIGN_IN = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** Two tries, each with its sign-in, end within the voice server's 20 s for the relay. */
const TIMEOUT_MS = 4000;
const RETRY_AFTER_MS = 1000;
const MS_PER_SECOND = 1000;
/** Google signs in for an hour at most; a new sign-in is made this long before one ends. */
const SIGN_IN_S = 3600;
const RENEW_BEFORE_S = 300;
/** Past a day the phone's own reading has caught up: Google drops the push rather than waking it for old news. */
const KEPT_FOR = "86400s";

/** The service account's key, as Google writes it (its other fields unread): JSON, in base64 (`FCM_SERVICE_ACCOUNT`). */
const ServiceAccount = z.object({
  client_email: z.string().min(1),
  private_key: z.string().min(1),
  project_id: z.string().regex(/^[a-z0-9-]+$/),
});
const SignedIn = z.object({ access_token: z.string().min(1) });
const Refusal = z.object({
  error: z.object({
    details: z.array(z.object({ errorCode: z.string().optional() })).optional(),
    status: z.string().optional(),
  }),
});

/** Google's own word for why it refused, `UNREGISTERED` for a dead token, else its general status. */
const refusalOf = (body: string): string => {
  try {
    const { error } = Refusal.parse(JSON.parse(body));
    return (
      error.details?.find((d) => (d.errorCode ?? "") !== "")?.errorCode ??
      error.status ??
      "Refused"
    );
  } catch {
    return "Refused";
  }
};

/** Whether the phone shows it: Google may wake a sleeping phone at once for these, and slows an app that does so for nothing. */
const isNews = (push: GooglePush) =>
  push.kind !== "requestsForOwner.removed" &&
  push.kind !== "chat.messages.removed" &&
  !("level" in push && push.level === "passive");

/** The message, data only: Google shows nothing of its own, so what the phone shows is always the phone's. */
export const fcmMessageOf = (push: GooglePush, token: string) => ({
  message: {
    android: { priority: isNews(push) ? "HIGH" : "NORMAL", ttl: KEPT_FOR },
    // Google takes strings alone: what was removed goes as its ids with a comma between.
    data: {
      kind: push.kind,
      ...("level" in push && push.level ? { level: push.level } : {}),
      ...("pushId" in push ? { pushId: push.pushId } : {}),
      ...("removed" in push ? { removed: push.removed.join(",") } : {}),
    },
    token,
  },
});

/** `fetch`, as far as this uses it: a test's way to see the requests. */
type Send = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Sends through Google with the service account in `account`. A token Google calls gone is answered as Apple answers one
 * (410 `Unregistered`), so every version of the voice server drops it. Any other refusal keeps the token, another app's
 * (`SENDER_ID_MISMATCH`) included: a wrong key of ours would get that for every living phone.
 */
export const fcmPusher = (
  account: string,
  send: Send = fetch,
  pause: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms)
): Pusher => {
  const { client_email, private_key, project_id } = ServiceAccount.parse(
    JSON.parse(Buffer.from(account, "base64").toString("utf8"))
  );
  const key = createPrivateKey(private_key);
  let signedIn: { until: number; with: Promise<string> } | undefined;

  const signIn = async (now: number) => {
    const part = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
      aud: SIGN_IN,
      exp: now + SIGN_IN_S,
      iat: now,
      iss: client_email,
      scope: FCM_SCOPE,
    };
    const input = `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}`;
    const signature = sign("sha256", Buffer.from(input), key);
    const answer = await send(SIGN_IN, {
      body: new URLSearchParams({
        assertion: `${input}.${signature.toString("base64url")}`,
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      }),
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!answer.ok) {
      throw new Error(`Google sign-in ${answer.status}`);
    }
    return SignedIn.parse(await answer.json()).access_token;
  };
  /** One sign-in for every push of its hour, pushes that come together included. A failed one is forgotten. */
  const bearer = () => {
    const now = Math.floor(Date.now() / MS_PER_SECOND);
    if (!signedIn || now >= signedIn.until) {
      const mine = {
        until: now + SIGN_IN_S - RENEW_BEFORE_S,
        with: signIn(now),
      };
      signedIn = mine;
      mine.with.catch(() => {
        if (signedIn === mine) {
          signedIn = undefined;
        }
      });
    }
    return signedIn.with;
  };

  const tryOnce = async (body: string) => {
    const answer = await send(
      `https://fcm.googleapis.com/v1/projects/${project_id}/messages:send`,
      {
        body,
        headers: {
          authorization: `Bearer ${await bearer()}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    return { status: answer.status, text: await answer.text() };
  };

  /** A second message for the same id is one notification on the phone, so a try cut off, met by Google down, or refused
   * for its sign-in (made anew) is made again. */
  const tryTwice = async (
    body: string,
    attempts = 1
  ): Promise<{
    answer: { status: number; text: string };
    attempts: number;
  }> => {
    try {
      const answer = await tryOnce(body);
      if (answer.status === 401) {
        signedIn = undefined;
      }
      if ((answer.status < 500 && answer.status !== 401) || attempts > 1) {
        return { answer, attempts };
      }
    } catch (error) {
      if (attempts > 1) {
        throw error;
      }
    }
    await pause(RETRY_AFTER_MS);
    return await tryTwice(body, attempts + 1);
  };

  return async (token: string, push: RelayPush): Promise<PushResponse> => {
    if (!isForGoogle(push)) {
      throw new Error(`${push.kind} never goes to Google`);
    }
    const body = JSON.stringify(fcmMessageOf(push, token));
    const { answer, attempts } = await tryTwice(body);
    const said = { attempts, host: "google" as const };
    if (answer.status === 200) {
      return { ...said, body: "", status: 200 };
    }
    const reason = refusalOf(answer.text);
    return reason === "UNREGISTERED"
      ? {
          ...said,
          body: JSON.stringify({ reason: "Unregistered" }),
          status: 410,
        }
      : { ...said, body: JSON.stringify({ reason }), status: answer.status };
  };
};
