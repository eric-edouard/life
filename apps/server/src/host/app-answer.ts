import { isOn } from "../core/outputs";
import { WINDOWS } from "../core/platform";
import { readOwner } from "../memory/read-truth";
import { payments } from "../payments/backend";
import { readVoiceSecrets } from "../sources/voice-server-call";
import { LOCAL_PORT } from "./http/http";
import { localKey } from "./http/local-key";
import { hasPairedPhone } from "./http/oauth";
import { started } from "./init";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "./supervised";
import { hasElevenLabsKeyOf } from "./voice";

// `life app`'s answer, one object: the Mac app reads it as the helper's JSON, the Windows host calls it in process.
// Neither keeps a copy of what a host keeps running or how often it runs the nightly.

/** Whether voice's ElevenLabs key is set, as `voice` reads it: the key its server needs. */
const hasVoiceKey = () => {
  try {
    return hasElevenLabsKeyOf(readVoiceSecrets());
  } catch {
    return false;
  }
};

/** The owner's stored name, email and phone from truth/people.yaml; null when unset or unreadable. */
const ownerInfo = () => {
  try {
    return readOwner() ?? null;
  } catch {
    return null;
  }
};

/** What `life app` answers: whether Life is set up, whether a phone is paired, the status page the gateway serves on this Mac with the key that opens it (`localKey`), and the helper commands a host keeps running with how often it runs the nightly and restarts a stopped command (`supervisedOf`). */
export function appAnswer() {
  const desk = isOn("desk");
  return {
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    owner: ownerInfo(),
    phonePaired: hasPairedPhone(),
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    started: started(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    supervised: supervisedOf({
      desk,
      hasVoiceKey: hasVoiceKey(),
      payments: payments() !== undefined,
      windows: WINDOWS,
    }),
  };
}
