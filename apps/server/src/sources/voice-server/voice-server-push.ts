import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Push } from "../../core/push";
import { voiceServerMissing, writeVoiceServer } from "./voice-server-call";

/** A push to his phone through the voice server (`POST /notifications`), logged like a correction; nothing without the voice server set up. Never throws: a failure is its log line. Whether the voice server took it. */
export async function notifyPhone(push: Push) {
  if (voiceServerMissing()) {
    return false;
  }
  return await writeVoiceServer("POST", "/notifications", push).then(
    () => true,
    (e) => {
      log("voice.write", { ...errorOf(e), phase: "failed" });
      return false;
    }
  );
}
