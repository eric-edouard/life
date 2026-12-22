import { LOCAL_SPEECH_LANGUAGES } from "../../core/local-speech-languages";
import type { VoiceTranscriber } from "../../core/settings";
import {
  baseLanguageOf,
  languageCodeOf,
} from "../../memory/identity/languages";
import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import { hostPlatform } from "../platform/host-platform";

// What this computer is, for setup's first step: its name, chip, memory and free space, and whether it can hear his
// voice itself. The Mac app and a Windows host read it through `life computer`, so neither keeps its own copy.

/** Voice's language modes, its `transcriber` switch (`apps/voice-server/openapi.json`, `Switches`). */
export type LanguageMode = VoiceTranscriber;

const LOCAL_CODES = new Set<string>(
  LOCAL_SPEECH_LANGUAGES.map(([code]) => code)
);

/**
 * The effective voice transcriber switch from stored `transcriber`: capable-Mac `init` seeds `local` automatically
 * (which sends nothing to the cloud), while cloud modes (`hybrid`, `mai`) require explicit authorization and are never
 * inferred from languages, credentials, or legacy `speech`/`scribe` values. `hybrid` applies only on a capable
 * computer; on an incapable computer it never silently widens to `mai`. Pure.
 */
export function effectiveVoiceTranscriberOf(
  transcriber: VoiceTranscriber | undefined,
  capable = hostPlatform.isCapableHere()
): LanguageMode {
  if (transcriber === "mai") {
    return "mai";
  }
  if (transcriber === "hybrid" && capable) {
    return "hybrid";
  }
  return "local";
}

/**
 * Whether cloud transcription (`OPENROUTER_API_KEY`) is explicitly authorized for this computer: only `hybrid` on a
 * capable computer or explicit cloud-only `mai`. Pure.
 */
export const isCloudVoiceAuthorized = (
  transcriber: VoiceTranscriber | undefined,
  capable = hostPlatform.isCapableHere()
): boolean => effectiveVoiceTranscriberOf(transcriber, capable) !== "local";

/**
 * Setup's language mode preview and choice for `names` on a computer with `capable` local speech: on an incapable
 * computer, `mai` (whole recording cloud-only, explicitly disclosed before tapping); on a capable computer, `local`
 * when empty or every language is in `LOCAL_SPEECH_LANGUAGES`, else `hybrid` (local six languages plus MAI via
 * OpenRouter on Azure for identified other-language turns, including Other). Pure.
 */
export function setupLanguageModeOf(
  names: readonly string[],
  capable: boolean
): LanguageMode {
  if (!capable) {
    return "mai";
  }
  if (names.length === 0) {
    return "local";
  }
  const codes = setupLanguageCodesOf(names);
  if (codes.some((code) => code === undefined)) {
    return "hybrid";
  }
  return codes.every(
    (code) => code !== undefined && LOCAL_CODES.has(baseLanguageOf(code))
  )
    ? "local"
    : "hybrid";
}

/** Setup labels resolved to real language codes; Other remains unspecified. */
export const setupLanguageCodesOf = (names: readonly string[]) =>
  names.map(languageCodeOf);

/** His saved languages as setup's pills name them: one with no pill of its own is Other. */
export const setupLanguageNamesOf = (codes: readonly string[]): string[] => [
  ...new Set(
    codes.map(
      (code) =>
        SETUP_CATALOG.languages.find((l) => l.code === baseLanguageOf(code))
          ?.name ?? "Other"
    )
  ),
];

export const readComputer = () => hostPlatform.readComputer();
