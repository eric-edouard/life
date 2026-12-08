import { existsSync, readFileSync, statSync } from "node:fs";
import { log } from "../../core/log";
import { isOwnLife, WINDOWS } from "../../core/platform";
import { refuseOutwardInCopy } from "../../core/replay";
import { SECRETS } from "../../core/secret";
import { settings } from "../../core/settings";

/** Voice's server, on loopback only (`host/voice.ts` runs it there); Life's origin forwards `/voice` to it. */
export const VOICE_URL = "http://127.0.0.1:47613";

/** `file`'s text, none when there is none; a file group or others can access is refused (on the Mac: Windows has no mode bits). */
export function readOwnerOnly(file: string, windows = WINDOWS) {
  if (!existsSync(file)) {
    return;
  }
  // Windows reports 0o666 for every writable file: there is no POSIX mode, the folder's ACL is the access.
  if (!windows) {
    // biome-ignore lint/suspicious/noBitwiseOperators: a mode's bits.
    const mode = statSync(file).mode & 0o777;
    // biome-ignore lint/suspicious/noBitwiseOperators: a mode's bits.
    if (mode & 0o077) {
      throw new Error(
        `${file} is readable by others (mode ${mode.toString(8)}); run chmod 600 on it, then restart`
      );
    }
  }
  return readFileSync(file, "utf8");
}

/** Voice's secrets as stored (`{}` without the file), refused when others can read them. */
export const readVoiceSecrets = (file = SECRETS.voiceSecrets) =>
  JSON.parse(readOwnerOnly(file) ?? "{}") as Record<string, unknown>;

/** One secret of them, trimmed; none when absent or blank. */
export const secretOf = (secrets: Record<string, unknown>, key: string) => {
  const v = secrets[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};

/** The voice server (REST API): its address from settings, else voice's; its token voice's device token (his own Life only) (the routes Life calls, apple-health, notifications and the naming queue included), else `VOICE_TOKEN`. */
const voiceServerUrl = () => settings().voice?.url ?? VOICE_URL;
const voiceServerToken = () =>
  (isOwnLife() ? secretOf(readVoiceSecrets(), "deviceToken") : undefined) ??
  process.env.VOICE_TOKEN;

/** What keeps the voice server from being read: its address or its token missing, or its secrets file unsafe; nothing when it is set up. */
export function voiceServerMissing() {
  try {
    return voiceServerUrl() && voiceServerToken()
      ? undefined
      : "voice server not set up (settings: voice; voice's deviceToken or env VOICE_TOKEN)";
  } catch (e) {
    return (e as Error).message;
  }
}

/** The voice server's address and token, or why it can't be read. */
export function readVoiceServerConfig() {
  const why = voiceServerMissing();
  if (why) {
    throw new Error(why);
  }
  return { token: voiceServerToken() ?? "", url: voiceServerUrl() ?? "" };
}

/**
 * GET `path`, or send `body` to it (POST unless `method` says otherwise): JSON, or bytes as they are when `type` names
 * them. A refusal throws with its `status`.
 */
export async function call(
  path: string,
  timeoutS = 60,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  type = "application/json"
) {
  const { url, token } = readVoiceServerConfig();
  const res = await fetch(`${url}${path}`, {
    body:
      body === undefined || body instanceof Uint8Array
        ? (body as BodyInit | undefined)
        : JSON.stringify(body),
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": type }),
    },
    method,
    signal: AbortSignal.timeout(timeoutS * 1000),
  });
  if (!res.ok) {
    throw Object.assign(
      new Error(`voice server ${method} ${path.split("?")[0]}: ${res.status}`),
      { status: res.status }
    );
  }
  return (await res.json()) as unknown;
}

export type Write = [method: string, path: string, body: unknown];

/** One write to the voice server, logged before and after: its body's field names, never their values or the voice server's answer. */
export async function writeVoiceServer(...[method, path, body]: Write) {
  refuseOutwardInCopy("a write to the voice server");
  const fields = body && typeof body === "object" ? Object.keys(body) : [];
  log("voice.write", { fields, method, path, phase: "before" });
  const after = await call(path, 60, body, method);
  log("voice.write", { fields, method, path, phase: "after" });
  return after;
}
