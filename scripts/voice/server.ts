// Local diagnostics use the same managed loopback destination as the connector.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  APP_MACHINE_DIR,
  USER_PORT_OFFSET,
  WINDOWS,
} from "@life/server/src/core/platform";

const VOICE_URL = `http://127.0.0.1:${47_613 + USER_PORT_OFFSET}`;
const VOICE_SECRETS_FILE = join(APP_MACHINE_DIR, "voice-quiet", "secrets.json");

function readVoiceProxyToken(file = VOICE_SECRETS_FILE): string | undefined {
  if (!existsSync(file)) {
    return undefined;
  }
  if (!WINDOWS) {
    const mode = statSync(file).mode % 0o1000;
    if (mode % 0o100 !== 0) {
      throw new Error(
        `${file} is readable by others (mode ${mode.toString(8)}); run chmod 600 on it, then restart`
      );
    }
  }
  const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("voiceProxyToken" in parsed)
  ) {
    return undefined;
  }
  const value = parsed.voiceProxyToken;
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

export async function serverFetch(path: string) {
  const target = new URL(path, VOICE_URL);
  if (
    target.origin !== VOICE_URL ||
    !["/events", "/diagnostics"].includes(target.pathname)
  ) {
    throw new Error("Expected a local voice diagnostic");
  }
  const token = readVoiceProxyToken();
  if (token === undefined || token === "") {
    throw new Error("Voice is unavailable");
  }
  const res = await fetch(target, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
  });
  if (!res.ok) {
    throw new Error(`GET ${path} answered ${res.status}`);
  }
  return res;
}
