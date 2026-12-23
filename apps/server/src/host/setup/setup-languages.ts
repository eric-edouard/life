import { z } from "zod";

import { SECOND } from "../../core/clock";
import { readOpenRouterKey } from "../../core/secret";
import { settings } from "../../core/settings";
import { readOwnerEntry } from "../../memory/identity/read-truth";
import { ME } from "../../records/people-file";
import { changeDirectoryEntry } from "../acts/change-directory-entry";
import {
  setupLanguageCodesOf,
  setupLanguageModeOf,
  setupLanguageNamesOf,
} from "../platform/computer";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { stopVoiceServer } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { changeSetting } from "../settings/settings-gate";

const writeLanguages = async (names: string[], said: string): Promise<void> => {
  // A saved language whose pill stays ticked keeps its own code: `pt-BR`, or one only Other stands for.
  const kept = (readOwnerEntry()?.languages ?? []).filter((code) =>
    setupLanguageNamesOf([code]).every((name) => names.includes(name))
  );
  const added = names.filter(
    (name) => !setupLanguageNamesOf(kept).includes(name)
  );
  const languages = [
    ...new Set([
      ...kept,
      ...setupLanguageCodesOf(added).filter((code) => code !== undefined),
    ]),
  ];
  if (languages.length > 0) {
    await changeDirectoryEntry({
      action: "edit",
      id: ME,
      kind: "person",
      languages,
      said,
    });
  }
};

// The Windows supervisor starts the child from the saved choice. Prepare
// credentials first. A change-log failure can reject a save after persistence.
const publishWindowsChoice = async (
  prepare: () => Promise<number>,
  publish: () => Promise<unknown>,
  restore: () => Promise<unknown>
): Promise<number> => {
  const code = await prepare();
  if (code === 0) {
    try {
      await publish();
    } catch (error) {
      await restore();
      throw error;
    }
  }
  return code;
};

const activateVoice = async (
  startVoice: () => Promise<number>,
  reconcile: typeof reconcileVoiceSwitches,
  isCapable: boolean
): Promise<number> => {
  const code = await startVoice();
  if (
    code === 0 &&
    !(await reconcile(settings(), {
      capable: isCapable,
      tries: 5,
      waitMs: SECOND,
    }))
  ) {
    throw new Error("The voice server is not answering.");
  }
  return code;
};

/** The setup tap's labels, before anything is written or allowed through Windows' setup door. */
export function parseSetupLanguages(text: string): string[] {
  const names = z
    .array(z.string().min(1))
    .min(1)
    .max(100)
    .parse(JSON.parse(text));
  const codes = setupLanguageCodesOf(names);
  if (names.some((name, i) => name !== "Other" && codes[i] === undefined)) {
    throw new Error("Unknown setup language.");
  }
  return names;
}

/** Windows shows its scopes as explicit choices, even before the chosen model is ready. Local stays local whatever
 * languages are ticked: only the mixed or the cloud choice sends any audio. */
const windowsModeOf = (names: string[], displayedMode: string) =>
  displayedMode === "mai"
    ? "mai"
    : displayedMode === "hybrid"
      ? setupLanguageModeOf(names, true)
      : "local";

/**
 * Setup's explicit language and transcription choice: writes real language codes via the directory's one writer
 * (never Other), stores the explicit `voice.transcriber` choice (`local`, `hybrid` with a language local speech doesn't
 * cover, or `mai`; a Windows build with speech takes all three, before its model is installed too) after requiring a configured OpenRouter key for cloud choices, then
 * starts/refreshes voice and reconciles switches. Rolls back the stored choice if voice fails to start or answer.
 */
export async function setupLanguages(
  text: string,
  displayedMode: string,
  startVoice: () => Promise<number>,
  opts: {
    bundled?: boolean;
    capable?: boolean;
    windows?: boolean;
    stopServer?: () => Promise<void>;
    reconcile?: typeof reconcileVoiceSwitches;
  } = {}
) {
  const names = parseSetupLanguages(text);
  const capable = opts.capable ?? hostPlatform.isCapableHere();
  const windows = opts.windows ?? hostPlatform.windows;
  const bundled = opts.bundled ?? hostPlatform.speech?.bundled() === true;
  const mode =
    windows && bundled
      ? windowsModeOf(names, displayedMode)
      : setupLanguageModeOf(names, capable);
  if (mode !== displayedMode) {
    throw new Error(
      "Transcription settings changed. Review your languages and try again."
    );
  }
  if (mode !== "local" && readOpenRouterKey() === undefined) {
    throw new Error("Connect OpenRouter first to use cloud transcription.");
  }
  const said = `Setup languages: ${names.join(", ")}`;
  await writeLanguages(names, said);
  const previous = settings().voice?.transcriber ?? null;
  const save = (
    value: typeof previous,
    reason: string
  ): ReturnType<typeof changeSetting> =>
    changeSetting([{ key: "voice.transcriber", value }], reason, "setup", {
      by: "tap",
    });
  if (hostPlatformFor(windows).keepsVoice === "supervisor") {
    return await publishWindowsChoice(
      startVoice,
      () => save(mode, said),
      () => save(previous, `${said} (reverted)`)
    );
  }

  const stop = opts.stopServer ?? stopVoiceServer;
  const activate = (): Promise<number> =>
    activateVoice(
      startVoice,
      opts.reconcile ?? reconcileVoiceSwitches,
      capable
    );
  let isApplied = false;
  try {
    await save(mode, said);
    const code = await activate();
    isApplied = code === 0;
    return code;
  } finally {
    if (!isApplied) {
      // A lost acknowledgement can mean the switch was already applied. Remove
      // the process holding the grant before rebuilding from the previous choice.
      try {
        await stop();
      } finally {
        await save(previous, `${said} (reverted)`);
      }
      if (capable || previous === "mai") {
        const restored = await activate().catch(() => 1);
        if (restored !== 0) {
          await stop();
        }
      }
    }
  }
}
