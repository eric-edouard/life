// Local diagnostics use the same managed loopback destination as the connector.
import {
  readVoiceSecrets,
  secretOf,
  VOICE_URL,
} from "@life/server/src/voice-server/voice-server-call";

export async function serverFetch(path: string) {
  const target = new URL(path, VOICE_URL);
  if (
    target.origin !== VOICE_URL ||
    !["/events", "/diagnostics"].includes(target.pathname)
  ) {
    throw new Error("Expected a local voice diagnostic");
  }
  const token = secretOf(readVoiceSecrets(), "voiceProxyToken");
  if (!token) throw new Error("Voice is unavailable");
  const res = await fetch(target, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
  });
  if (!res.ok) throw new Error(`GET ${path} answered ${res.status}`);
  return res;
}
