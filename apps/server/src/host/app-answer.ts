import { createHash } from "node:crypto";
import { SETUP_CATALOG } from "../core/mac-step-catalog";
import { isOn } from "../core/outputs";
import { WINDOWS } from "../core/platform";
import { settings } from "../core/settings";
import { readOwner } from "../memory/read-truth";
import { readVoiceSecrets } from "../sources/voice-server/voice-server-call";
import { LOCAL_PORT } from "./connector-http";
import { isSetUp } from "./init";
import { localKey } from "./local-key";
import { hasPairedPhone } from "./oauth-store";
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

/** What `life app` answers: whether Life is set up, whether a phone is paired, the status page the gateway serves on this Mac with the key that opens it (`localKey`), and the helper commands a host keeps running with how often it runs the nightly and restarts a stopped command (`supervisedOf`), whether Life.app opens at login (`openAtLogin`) and whether its Sparkle looks for updates (`updateChecks`), both read at launch, and the setup catalog its setup window draws (`SETUP_CATALOG`). */
export function appAnswer() {
  const desk = isOn("desk");
  return {
    gatewayFingerprint: createHash("sha256")
      .update(JSON.stringify(settings().connector ?? {}))
      .digest("hex"),
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    openAtLogin: settings().openAtLogin !== false,
    owner: ownerInfo(),
    phonePaired: hasPairedPhone(),
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    settingsFingerprint: createHash("sha256")
      .update(JSON.stringify(settings()))
      .digest("hex"),
    setup: SETUP_CATALOG,
    started: isSetUp(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    supervised: supervisedOf({
      desk,
      hasVoiceKey: hasVoiceKey(),
      windows: WINDOWS,
    }),
    updateChecks: settings().updateChecks !== false,
  };
}
