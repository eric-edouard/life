import { isOn } from "../core/outputs";
import { WINDOWS } from "../core/platform";
import { engineKeys } from "../models/llm";
import { readVoiceSecrets, secretOf } from "../sources/voice-server-call";
import { LOCAL_PORT } from "./http/http";
import { localKey } from "./http/local-key";
import { hasPairedPhone } from "./http/oauth";
import { started } from "./init";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "./supervised";

// `life app`'s answer, one object: the Mac app reads it as the helper's JSON, the Windows host calls it in process.
// Neither keeps a copy of what a host keeps running or how often it runs the nightly.

/** Whether voice's ElevenLabs key is set, as `voice` reads it: the key its server needs. */
const hasVoiceKey = () => {
  try {
    return secretOf(readVoiceSecrets(), "elevenLabsKey") !== undefined;
  } catch {
    return false;
  }
};

/** What `life app` answers: whether Life is set up, whether the desk is on, the keys of its AI engines, whether a phone is paired, the status page the watcher serves on this Mac with the key that opens it (`localKey`), and the helper commands a host keeps running with how often it runs the nightly and restarts a stopped command (`supervisedOf`). */
export function appAnswer() {
  const desk = isOn("desk");
  return {
    /** Whether the desk is on: the host starts its helper (`desk`) only then. */
    desk,
    engineKeys: engineKeys(),
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    phonePaired: hasPairedPhone(),
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    started: started(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    supervised: supervisedOf({
      desk,
      hasVoiceKey: hasVoiceKey(),
      windows: WINDOWS,
    }),
  };
}
