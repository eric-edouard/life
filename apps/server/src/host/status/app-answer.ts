import { digest } from "../../core/hash";
import { isOn } from "../../core/outputs";
import { readProgram } from "../../core/proc";
import { settings } from "../../core/settings";
import { readOwner } from "../../memory/identity/read-truth";
import { readVoiceSecrets } from "../../sources/voice-server/voice-server-call";
import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { hasPairedPhone } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "../processes/supervised";
import { hasElevenLabsKeyOf } from "../processes/voice";
import { isSetUp } from "../setup/init";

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
  const agentService = isOn("desk");
  return {
    gatewayFingerprint: digest(
      "sha256",
      JSON.stringify(settings().connector ?? {}),
      64
    ),
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    openAtLogin: settings().openAtLogin !== false,
    owner: ownerInfo(),
    phonePaired: hasPairedPhone(),
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    settingsFingerprint: digest("sha256", JSON.stringify(settings()), 64),
    setup: setupCatalogOf(),
    started: isSetUp(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    supervised: supervisedOf({
      desk: agentService,
      hasVoiceKey: hasVoiceKey(),
      windows: hostPlatform.windows,
    }),
    updateChecks: settings().updateChecks !== false,
  };
}

/** Offer Codex only where the agent service can launch the installed CLI. */
export const setupCatalogOf = (
  hasCodex = readProgram("codex") !== "codex"
) => ({
  ...SETUP_CATALOG,
  aiPicks: SETUP_CATALOG.aiPicks.filter((p) => p.id !== "codex" || hasCodex),
});
