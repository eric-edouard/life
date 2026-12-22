import { digest } from "../../core/hash";
import { isOn } from "../../core/outputs";
import { readOpenRouterKey } from "../../core/secret";
import { settings } from "../../core/settings";
import { readOwner, readOwnerEntry } from "../../memory/identity/read-truth";
import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import { isBackupKeyUnsaved } from "../backups/backup";
import { connectorOrigin, LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { hasPairedPhone } from "../connector/oauth-store";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import {
  GATEWAY_COMMAND,
  NIGHTLY_COMMAND,
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "../processes/supervised";
import { canRunVoiceServerOf, voicePathsHere } from "../processes/voice";
import { readAIAccountsOverview } from "../settings/ai-accounts-overview";
import { connectorAddressOf } from "../settings/settings-gate";
import { setupLanguageNamesOf } from "../setup/computer";
import { isSetUp } from "../setup/init";
import { readFullDiskAccessBootstrap } from "../setup/mac-access";
import { transcriptionStepStatus } from "../setup/mac-steps";
import { isUpdateChecksAllowed } from "./update-checks-policy";

// `life app`'s answer, one object: the Mac app reads it as the helper's JSON, the Windows host calls it in process.
// Neither keeps a copy of what a host keeps running or how often it runs the nightly.

/** Windows supervises the same server that the launch table permits. */
const canRunVoiceServer = () => {
  try {
    const current = settings();
    return canRunVoiceServerOf({
      at: voicePathsHere(),
      capable: hostPlatform.isCapableHere(),
      openRouterKey: readOpenRouterKey(),
      phoneDictation: current.phone?.dictation,
      transcriber: current.voice?.transcriber,
    });
  } catch {
    return false;
  }
};

/** The owner's stored name, email, phone and languages (as setup names them) from truth/people.yaml; null when unset or
 * unreadable. */
const ownerInfo = () => {
  try {
    const owner = readOwner();
    const languages = setupLanguageNamesOf(readOwnerEntry()?.languages ?? []);
    return owner
      ? { ...owner, ...(languages.length > 0 && { languages }) }
      : null;
  } catch {
    return null;
  }
};

/**
 * What `life app` answers: whether Life is set up, whether a phone is paired, the status page the gateway serves on this
 * Mac with the key that opens it (`localKey`), and the helper commands a host keeps running with how often it runs the
 * nightly and restarts a stopped command (`supervisedOf`), whether Life.app opens at login (`openAtLogin`) and whether its
 * Sparkle looks for updates (`updateChecks`), both applied as they change, the setup catalog its setup window draws
 * (`SETUP_CATALOG`), and where an assistant adds Life (`connectorAddress`, the phone's own rule, `connectorAddressOf`:
 * the connector's `<origin>/mcp`, null while it is off or only this Mac reaches it), shown on `Pair an app…`.
 */
export function appAnswer() {
  const current = settings();
  const agentService = isOn("agentService");
  return {
    aiOverview: readAIAccountsOverview({
      words: hostPlatformFor(hostPlatform.windows).words,
    }),
    // Whether, never the key: setup alone fetches it (`backup unsaved-key`).
    backupKeyUnsaved: isBackupKeyUnsaved(),
    connectorAddress:
      connectorAddressOf(connectorOrigin()).connectorAddress ?? null,
    fullDiskAccess: readFullDiskAccessBootstrap(),
    gatewayCommand: [...GATEWAY_COMMAND],
    gatewayFingerprint: digest(
      "sha256",
      JSON.stringify(current.connector ?? {}),
      64
    ),
    nightlyCommand: [...NIGHTLY_COMMAND],
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    openAtLogin: current.openAtLogin !== false,
    owner: ownerInfo(),
    phonePaired: hasPairedPhone(),
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    settingsFingerprint: digest("sha256", JSON.stringify(current), 64),
    setup: setupCatalogOf(),
    started: isSetUp(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    supervised: supervisedOf({
      agentService,
      canRunVoiceServer: canRunVoiceServer(),
      useLocalSpeech: current.voice?.transcriber !== "mai",
      windows: hostPlatform.windows,
    }),
    transcriptionStatus: transcriptionStepStatus(current),
    updateChecks: isUpdateChecksAllowed(),
  };
}

/** Offer every AI choice in setup, including Codex when Life installs its private copy on demand. */
export const setupCatalogOf = () => ({
  ...SETUP_CATALOG,
  aiPicks: [...SETUP_CATALOG.aiPicks],
});
