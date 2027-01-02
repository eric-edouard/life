import { existsSync, readFileSync, statSync } from "node:fs";

import { envSecret } from "../core/env-secret";
import { isLocalHelper } from "../core/local-http";
import { log } from "../core/log";
import { isOwnLife, USER_PORT_OFFSET, WINDOWS } from "../core/platform";
import { refuseOutwardInCopy } from "../core/replay";
import { SECRETS } from "../core/secret";
import { settings } from "../core/settings";

/** Voice's server, on loopback only (`host/processes/voice.ts` runs it there); Life's origin forwards `/voice` to it. */
export const VOICE_URL = `http://127.0.0.1:${47_613 + USER_PORT_OFFSET}`;

/** `file`'s text, none when there is none; a file group or others can access is refused (on the Mac: Windows has no mode bits). */
export function readOwnerOnly(file: string, windows = WINDOWS) {
  if (!existsSync(file)) {
    return;
  }
  // Windows reports 0o666 for every writable file: there is no POSIX mode, the folder's ACL is the access.
  if (!windows) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) {
      throw new Error(
        `${file} is readable by others (mode ${mode.toString(8)}); run chmod 600 on it, then restart`
      );
    }
  }
  return readFileSync(file, "utf-8");
}

/** Voice's secrets as stored (`{}` without the file), refused when others can read them. */
export const readVoiceSecrets = (file = SECRETS.voiceSecrets) =>
  JSON.parse(readOwnerOnly(file) ?? "{}") as Record<string, unknown>;

/** One secret of them, trimmed; none when absent or blank. */
export const secretOf = (secrets: Record<string, unknown>, key: string) => {
  const v = secrets[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};

/** The voice server (REST API): its address from settings, else voice's; its token Life's own scoped token (his own Life only), else `VOICE_TOKEN`. */
const voiceServerUrl = () => {
  const configured = settings().voice?.url;
  return configured === undefined ? VOICE_URL : configured.trim();
};
const voiceServerToken = () =>
  (isOwnLife() ? secretOf(readVoiceSecrets(), "lifeToken") : undefined) ??
  envSecret("VOICE_TOKEN");

/** Plain user-facing error when Life's voice-server token is missing (reopening Life or refreshing voice mints `lifeToken`). */
export const VOICE_SERVER_NOT_READY =
  "Voice server isn't ready. Reopen Life on your computer.";

/** Plain user-facing error when `voice.url` is intentionally blank (restarting voice cannot restore it). */
export const VOICE_SERVER_URL_BLANK =
  "Voice server address is empty. Set or clear it in Settings.";

/** Plain user-facing error when the voice-server secrets file cannot be read or parsed (restarting voice cannot repair it). */
export const VOICE_SERVER_SECRETS_UNREADABLE =
  "Life can't read the voice server's protected file on this computer.";

/** Missing voice-server configuration: plain user-facing message, with operator detail in `cause`. */
export class VoiceServerConfigError extends Error {
  readonly missing: "token" | "url";

  constructor(missing: "token" | "url") {
    super(
      missing === "url" ? VOICE_SERVER_URL_BLANK : VOICE_SERVER_NOT_READY,
      {
        cause: new Error(
          missing === "url"
            ? "voice server URL is blank (settings: voice.url)"
            : "voice server token is missing (voice's lifeToken or env VOICE_TOKEN)"
        ),
      }
    );
    this.name = "VoiceServerConfigError";
    this.missing = missing;
  }
}

/** The voice server's address and token, or throws why it can't be read. */
export function readVoiceServerConfig() {
  const url = voiceServerUrl();
  if (!url) {
    throw new VoiceServerConfigError("url");
  }
  const token = voiceServerToken();
  if (!token) {
    throw new VoiceServerConfigError("token");
  }
  return { token, url };
}

/** What keeps the voice server from being read, typed so callers know whether refreshing voice can fix it. */
type VoiceServerMissing =
  | { kind: "secrets"; why: string }
  | { kind: "token"; why: string }
  | { kind: "url"; why: string };

/** Why the voice server can't be read right now, with its typed kind; undefined when configured and readable. */
function readVoiceServerMissing(): VoiceServerMissing | undefined {
  try {
    readVoiceServerConfig();
    return undefined;
  } catch (error) {
    if (error instanceof VoiceServerConfigError) {
      return { kind: error.missing, why: error.message };
    }
    return {
      kind: "secrets",
      why: VOICE_SERVER_SECRETS_UNREADABLE,
    };
  }
}

/** What keeps the voice server from being read: its address or its token missing, or its secrets file unsafe; nothing when it is set up. */
export function voiceServerMissing() {
  return readVoiceServerMissing()?.why;
}

/** Whether refreshing/starting the voice server can fix the current missing voice-server config (`"voice"` for missing auto-minted token, `"none"` for blank URL or unreadable protected file). */
export function voiceServerMissingRetry(): "none" | "voice" | undefined {
  const problem = readVoiceServerMissing();
  if (problem === undefined) {
    return undefined;
  }
  return problem.kind === "token" ? "voice" : "none";
}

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
];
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
      body === undefined ||
      body instanceof Uint8Array ||
      body instanceof FormData
        ? (body as BodyInit | undefined)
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
  const fields = body && typeof body === "object" ? Object.keys(body) : [];
  log("voice.write", { fields, method, path, phase: "before" });
  const after = await send(method, path, { body, timeoutS });
  log("voice.write", { fields, method, path, phase: "after" });
  return after;
}
