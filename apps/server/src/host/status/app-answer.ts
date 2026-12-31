import { existsSync } from "node:fs";

import { digest } from "../../core/hash";
import { isOn } from "../../core/outputs";
import { readOpenRouterKey } from "../../core/secret";
import { settings } from "../../core/settings";
import { readOwner, readOwnerEntry } from "../../memory/identity/read-truth";
import { readStore, storeFiles } from "../../voice-server/voice-store";
import { conversationsHeldIn } from "../../voice-server/voice-turns";
import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import {
  checkHostTakeover,
  isMoveInProgress,
  isMoveParked,
} from "../backups/move-lease";
import { readMoveReceipt } from "../backups/move-receipt";
import { HOMESERVER_YAML } from "../bridges/bridges";
import {
  connectorAddressOf,
  connectorOrigin,
  LOCAL_PORT,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { hasPairedPhone } from "../connector/oauth-store";
import { readBackup } from "../health/backup-status";
import {
  isUpdateChecksAllowed,
  isUpdateDownloadsAllowed,
} from "../health/update-checks-policy";
import { runningImport } from "../integrations/unfinished-imports";
import { isBackupKeyUnsaved } from "../platform/backup-target";
import { setupLanguageNamesOf } from "../platform/computer";
import { speechModeOf } from "../platform/computer-facts";
import { hostPlatform } from "../platform/host-platform";
import { readFullDiskAccessBootstrap } from "../platform/mac-access";
import { readStorageEncryptionStatus } from "../platform/storage-encryption-windows";
import {
  isEmbedderModelDisabled,
  readEmbedderModelStatus,
} from "../processes/embedder-model";
import {
  GATEWAY_COMMAND,
  NIGHTLY_COMMAND,
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
  supervisedOf,
} from "../processes/supervised";
import {
  canRunVoiceServerOf,
  canTranscribeOf,
  embedderBinaryPath,
  voicePathsHere,
} from "../processes/voice";
import { readAIAccountsOverview } from "../settings/ai-accounts-overview";
import { reportingPeriodsOf } from "../settings/settings-gate";
import { isSetUp } from "../setup/init";
import { transcriptionStepStatus } from "../setup/mac-steps";
import { isLiveVoiceRunning } from "./live-voice-running";

// `life app`'s answer, one object: the Mac app reads it as the helper's JSON, the Windows host calls it in process.
// Neither keeps a copy of what a host keeps running or how often it runs the nightly.

/** Windows supervises what the launch table permits: the voice server, and what the speech service runs beside it. */
export const readSupervisedVoice = () => {
  try {
    const { voice } = settings();
    const capable = hostPlatform.isCapableHere();
    const inputs = {
      at: voicePathsHere(),
      capable,
      openRouterKey: readOpenRouterKey(),
      transcriber: voice?.transcriber,
    };
    const canRunVoiceServer = canRunVoiceServerOf(inputs);
    const canTranscribe = canTranscribeOf(inputs);
    return {
      canRunVoiceServer,
      speechMode: canTranscribe
        ? speechModeOf({
            capable,
            recognizes: hostPlatform.canRecognizeHere(),
            speakers: voice?.speakers !== false,
            transcriber: voice?.transcriber,
            hearsDictation: hostPlatform.hearsDictation,
          })
        : undefined,
    };
  } catch {
    return { canRunVoiceServer: false };
  }
};

/** Whether this host can supervise the local embedder now: enabled, verified model on disk, and `llama-server` binary present. */
export const readSupervisedEmbedder = (): boolean => {
  try {
    const semanticModel = settings().search?.semanticModel;
    return (
      hostPlatform.runsEmbedder &&
      !isEmbedderModelDisabled(undefined, undefined, semanticModel) &&
      readEmbedderModelStatus(undefined, undefined, semanticModel).state ===
        "ready" &&
      existsSync(
        embedderBinaryPath(voicePathsHere().helpers, hostPlatform.windows)
      )
    );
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
 * nightly and restarts a stopped command (`supervisedOf`), whether an export is being imported (`importRunning`: an update waits) or a live voice conversation runs (`liveVoiceRunning`: it waits too), whether Life.app opens at login (`openAtLogin`) and whether its
 * Sparkle looks for updates (`updateChecks`) and Life.app downloads the one on offer ahead (`updateDownloads`), all applied as they change, the setup catalog its setup window draws
 * (`SETUP_CATALOG`), and where an assistant adds Life (`connectorAddress`, the phone's own rule, `connectorAddressOf`:
 * the connector's `<origin>/mcp`, null while it is off or only this Mac reaches it), shown on `Pair an app…`.
 */
/** Whether any recordings exist locally to export. */
export const hasExportableRecordings = (): boolean => {
  try {
    if (!existsSync(storeFiles().file)) {
      return false;
    }
    const store = readStore();
    try {
      return conversationsHeldIn(store).count > 0;
    } finally {
      store.close();
    }
  } catch {
    return false;
  }
};

export function appAnswer() {
  const current = settings();
  const agentService = isOn("agentService");
  const moveParked = checkHostTakeover().stopped || isMoveParked();
  const moveSuppressed = moveParked || isMoveInProgress();
  const phonePaired = hasPairedPhone();
  return {
    aiOverview: readAIAccountsOverview({
      words: hostPlatform.words,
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
    importRunning: runningImport() !== null,
    liveVoiceRunning: isLiveVoiceRunning(),
    ...reportingPeriodsOf(current.reporting),
    moveParked,
    // A move's list is still open (`move-summary.ts`): what "Finish setup" opens.
    moveUnfinished: readMoveReceipt() !== null,
    nightlyCommand: [...NIGHTLY_COMMAND],
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    openAtLogin: moveParked ? false : current.openAtLogin !== false,
    owner: ownerInfo(),
    phonePaired,
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    settingsFingerprint: digest("sha256", JSON.stringify(current), 64),
    setup: setupCatalogOf(),
    showExportRecordings: hasExportableRecordings(),
    showTeachVoice: false,
    started: isSetUp(),
    status: { key: localKey(), url: `http://127.0.0.1:${LOCAL_PORT}/` },
    storageEncryption: readStorageEncryptionStatus({
      backupOn: isOn("backup") && Boolean(current.backup?.repository),
      hasVerifiedBackup: Boolean(readBackup()?.verifiedAt),
      isKeyUnsaved: isBackupKeyUnsaved(),
    }),
    supervised: moveSuppressed
      ? []
      : supervisedOf({
          agentService,
          canRunEmbedder: readSupervisedEmbedder(),
          hasHomeserver: existsSync(HOMESERVER_YAML),
          ...readSupervisedVoice(),
          windows: hostPlatform.windows,
        }),
    transcriptionStatus: transcriptionStepStatus(current),
    unlockFromPhone: moveParked
      ? false
      : current.host?.unlockFromPhone === true,
    updateChecks: isUpdateChecksAllowed(),
    updateDownloads: isUpdateDownloadsAllowed(),
  };
}

/** Offer every AI choice in setup, including Codex when Life installs its private copy on demand. */
export const setupCatalogOf = () => ({
  ...SETUP_CATALOG,
  aiPicks: [...SETUP_CATALOG.aiPicks],
});
