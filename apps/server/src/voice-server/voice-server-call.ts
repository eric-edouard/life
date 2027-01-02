import { existsSync, readFileSync, statSync } from "node:fs";

import { z } from "zod";

import { envSecret } from "../core/env-secret";
import { isLocalHelper } from "../core/local-http";
import { log } from "../core/log";
import { isOwnLife, USER_PORT_OFFSET, WINDOWS } from "../core/platform";
import { refuseOutwardInCopy } from "../core/replay";
import { SECRETS } from "../core/secret";
import { settings } from "../core/settings";
import { thrownErrorOf } from "../core/thrown-error";

/** Voice's server, on loopback only (`host/processes/voice.ts` runs it there); Life's origin forwards `/voice` to it. */
export const VOICE_URL = `http://127.0.0.1:${47_613 + USER_PORT_OFFSET}`;

/** `file`'s text, none when there is none; a file group or others can access is refused (on the Mac: Windows has no mode bits). */
export function readOwnerOnly(file: string, windows = WINDOWS) {
  if (!existsSync(file)) {
    return undefined;
  }
  // Windows reports 0o666 for every writable file: there is no POSIX mode, the folder's ACL is the access.
  if (!windows) {
    const mode = statSync(file).mode % 0o1000;
    if (mode % 0o100 !== 0) {
      throw new Error(
        `${file} is readable by others (mode ${mode.toString(8)}); run chmod 600 on it, then restart`
      );
    }
  }
  return readFileSync(file, "utf-8");
}

/** Voice's secrets as stored (`{}` without the file), refused when others can read them. */
export const readVoiceSecrets = (file = SECRETS.voiceSecrets) =>
  z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(readOwnerOnly(file) ?? "{}"));

/** One secret of them, trimmed; none when absent or blank. */
export const secretOf = (secrets: Record<string, unknown>, key: string) => {
  const v = secrets[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};

/** The voice server (REST API): its address from settings, else voice's; its token Life's own scoped token (his own Life only), else `VOICE_TOKEN`. */
const voiceServerUrl = () => settings().voice?.url ?? VOICE_URL;
const voiceServerToken = () =>
  (isOwnLife() ? secretOf(readVoiceSecrets(), "lifeToken") : undefined) ??
  envSecret("VOICE_TOKEN");

export const VOICE_SERVER_NOT_READY =
  "Voice isn’t ready. Reopen Life on your computer.";
export const VOICE_SERVER_SECRETS_UNREADABLE =
  "Life can’t read the protected voice file on this computer.";

/** Keep the operator diagnostic in the cause. The message reaches Settings and agents. */
export class VoiceServerConfigError extends Error {
  readonly missing: "secrets" | "token";

  constructor(missing: VoiceServerConfigError["missing"], cause: unknown) {
    super(
      missing === "token"
        ? VOICE_SERVER_NOT_READY
        : VOICE_SERVER_SECRETS_UNREADABLE,
      { cause }
    );
    this.name = "VoiceServerConfigError";
    this.missing = missing;
  }
}

export function readVoiceServerConfig() {
  const url = voiceServerUrl();
  let token: string | undefined;
  try {
    token = voiceServerToken();
  } catch (error) {
    throw new VoiceServerConfigError("secrets", thrownErrorOf(error));
  }
  if (token === undefined || token === "") {
    throw new VoiceServerConfigError(
      "token",
      new Error("voice server token is missing (lifeToken or VOICE_TOKEN)")
    );
  }
  return { token, url };
}

/** Only starting voice can mint the missing token. It cannot repair an unreadable file. */
export function readVoiceServerProblem():
  | { retry: "none" | "voice"; why: string }
  | undefined {
  try {
    readVoiceServerConfig();
    return undefined;
  } catch (error) {
    if (!(error instanceof VoiceServerConfigError)) throw error;
    return {
      retry: error.missing === "token" ? "voice" : "none",
      why: error.message,
    };
  }
}

export const voiceServerMissing = () => readVoiceServerProblem()?.why;

/** Every read Life makes, with the least token scope that opens it in voice's published contract. */
export const VOICE_SERVER_READS = {
  "GET /apple-health": "life",
  "GET /changes": "reader",
  "GET /conversations/{id}": "reader",
  "GET /naming-queue": "life",
  "GET /owner-voice": "life",
  "GET /owner-voice/clip": "life",
  "GET /recorded": "reader",
  "GET /recording-choice": "life",
  "GET /speakers/voices": "reader",
  "GET /spending": "reader",
  "GET /status/live": "reader",
  "GET /switches": "life",
  "GET /transcription-jobs/{id}/transcript": "reader",
  "GET /turns/clip": "life",
  "GET /visits": "reader",
  "GET /vocabulary": "life",
  "GET /where": "reader",
  "POST /owner-voice/candidates": "life",
  "POST /search": "reader",
  "POST /voice-notes/transcript": "corrections",
} as const;

/**
 * Every write Life makes to the voice server, as `METHOD /path/{param}` from its contract (`openapi.json`); any other is
 * refused before it is sent. A new write adds its line here.
 */
export const VOICE_SERVER_WRITES = [
  "POST /people/{id}/merge",
  "PATCH /people/{id}",
  "PUT /transcripts/{jobId}/speakers/{speakerLabel}",
  "PUT /conversations/{id}/title",
  "POST /naming-queue/answer",
  "POST /notifications",
  "POST /notifications/live-activity",
  "POST /owner-voice/confirm",
  "PUT /notifications/live-activity-token",
  "DELETE /notifications/live-activity-tokens",
  "DELETE /notifications/push-tokens",
  "PUT /recording-choice",
  "PUT /switches",
  "PUT /vocabulary",
] as const;

/** JSON responses from the voice server's push-notification write routes (`POST /notifications`, `live-activity*`, `push-tokens`). */
export const PushAnswer = z.object({
  reason: z.string().optional(),
  sent: z.boolean().optional(),
});
export const StoredAnswer = z.object({ stored: z.boolean() });
export const ClearedAnswer = z.object({ cleared: z.boolean() });

/** What his Live Activity is told of one ask: by voice, named by a wake's start; typed in the app, by his phone's id. */
export interface LiveActivityPayload<Around, Phase> {
  around: Around;
  ask: { wakeStart: string } | { askedAt: string; id: string };
  asked?: string;
  isDeleted?: true;
  isEnd: boolean;
  /** Worth Apple's budget: a new step or an outcome, never agents alone or a sign of life. */
  isNews: boolean;
  phase: Phase;
}

/** Body of `PUT /notifications/live-activity-token`. */
export interface LiveActivityTokenInput {
  askId?: string;
  clientId: string;
  token: string;
}

/** Body of `DELETE /notifications/push-tokens`. */
export interface ClearPushTokensInput {
  all?: boolean;
  keep?: readonly string[];
  tokens?: readonly string[];
}

// Twin of the voice server's `opening` (apps/voice-server/src/app.ts): a `{param}` is one path segment. Copied, since
// Life reads the voice server only through its contract.
export const voiceRoutePattern = (route: string) =>
  new RegExp(`^${route.replaceAll(/\{[^}]+\}/g, "[^/]+")}$`);
const WRITE_PATTERNS = VOICE_SERVER_WRITES.map(voiceRoutePattern);
const READ_PATTERNS = Object.keys(VOICE_SERVER_READS).map(voiceRoutePattern);
const routeOf = (path: string) => path.split("?")[0] ?? path;

interface Sent {
  body?: unknown;
  headers?: Record<string, string>;
  timeoutS?: number;
  /** The body's content type when it is bytes as they are. */
  type?: string;
}

/** Sends `body` (JSON, a form, or bytes as they are when `type` names them) or nothing; a refusal throws with its `status`. */
async function send(
  method: string,
  path: string,
  { body, headers, timeoutS = 60, type = "application/json" }: Sent
) {
  const { url, token } = readVoiceServerConfig();
  const reqHeaders = new Headers(headers);
  reqHeaders.set("authorization", `Bearer ${token}`);
  // A form names its own type, with its boundary.
  if (body !== undefined && !(body instanceof FormData)) {
    reqHeaders.set("content-type", type);
  }
  const res = await fetch(`${url}${path}`, {
    body:
      body === undefined
        ? undefined
        : body instanceof Uint8Array
          ? new Uint8Array(body)
          : body instanceof FormData
            ? body
            : JSON.stringify(body),
    headers: reqHeaders,
    ...(isLocalHelper(new URL(url)) && { proxy: false as const }),
    redirect: "manual",
    method,
    signal: AbortSignal.timeout(timeoutS * 1000),
  });
  if (!res.ok) {
    throw Object.assign(
      new Error(`voice server ${method} ${routeOf(path)}: ${res.status}`),
      { status: res.status }
    );
  }
  return (await res.json()) as unknown;
}

/** One read: GET `path`, or POST `body` to one of the reads by POST. Writes go through `writeVoiceServer`. */
export async function call(path: string, read: Sent = {}) {
  const method = read.body === undefined ? "GET" : "POST";
  if (!READ_PATTERNS.some((p) => p.test(`${method} ${routeOf(path)}`))) {
    throw new Error(
      `voice server ${method} ${routeOf(path)}: not a read in VOICE_SERVER_READS`
    );
  }
  return await send(method, path, read);
}

export interface Write {
  body?: unknown;
  method: "PATCH" | "POST" | "PUT" | "DELETE";
  path: string;
  timeoutS?: number;
}

/** One write of `VOICE_SERVER_WRITES`, logged before and after: its body's field names, never their values or the voice server's answer. */
export async function writeVoiceServer({
  body,
  method,
  path,
  timeoutS,
}: Write) {
  const route = `${method} ${routeOf(path)}`;
  if (!WRITE_PATTERNS.some((p) => p.test(route))) {
    throw new Error(`voice server ${route}: not in VOICE_SERVER_WRITES`);
  }
  refuseOutwardInCopy("a write to the voice server");
  const fields =
    typeof body === "object" && body !== null ? Object.keys(body) : [];
  log("voice.write", { fields, method, path, phase: "before" });
  const after = await send(method, path, { body, timeoutS });
  log("voice.write", { fields, method, path, phase: "after" });
  return after;
}
