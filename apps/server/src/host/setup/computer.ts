import {
  baseLanguageOf,
  languageCodeOf,
} from "../../memory/identity/languages";
import { LOCAL_LANGUAGES } from "../platform/computer-facts";
import { hostPlatform } from "../platform/host-platform";

// What this computer is, for setup's first step: its name, chip, memory and free space, and whether it can hear his
// voice itself. The Mac app and a Windows host read it through `life computer`, so neither keeps its own copy.

/** Languages the speech service routes to Scribe (`speech` mode) while local speech hears the rest. */
export const ROUTED_LANGUAGES = ["Thai"] as const;

/** Voice's language modes, its `transcriber` switch (`apps/voice-server/openapi.json`, `Switches`). */
const LANGUAGE_MODES = ["scribe", "speech", "local"] as const;
export type LanguageMode = (typeof LANGUAGE_MODES)[number];

const codesOf = (names: readonly string[]) =>
  new Set(names.flatMap((n) => languageCodeOf(n) ?? []));
const LOCAL_CODES = codesOf(LOCAL_LANGUAGES);
const ROUTED_CODES = codesOf(ROUTED_LANGUAGES);

/**
 * Voice's automatic language mode (`transcriber` switch) from his BCP 47 `languages`: `scribe` when this computer
 * cannot hear speech locally, when no languages are listed, or when any falls outside `LOCAL_LANGUAGES` and
 * `ROUTED_LANGUAGES`; `local` when all are local; `speech` when local plus routed. Pure.
 */
export function automaticLanguageModeOf(
  languages: readonly string[] | undefined,
  capable = hostPlatform.isCapableHere()
): LanguageMode {
  if (!(capable && languages && languages.length > 0)) {
    return "scribe";
  }
  const bases = languages.map(baseLanguageOf);
  if (bases.every((c) => LOCAL_CODES.has(c))) {
    return "local";
  }
  return bases.every((c) => LOCAL_CODES.has(c) || ROUTED_CODES.has(c))
    ? "speech"
    : "scribe";
}

/** Setup's names mapped on the server; an unknown language makes the whole choice need Scribe. */
export function setupLanguageModeOf(
  names: readonly string[],
  capable: boolean
): LanguageMode {
  const codes = setupLanguageCodesOf(names);
  return automaticLanguageModeOf(
    codes.every((code) => code !== undefined) ? codes : undefined,
    capable
  );
}

/** Setup labels resolved to real language codes; Other remains unspecified. */
export const setupLanguageCodesOf = (names: readonly string[]) =>
  names.map(languageCodeOf);

export const readComputer = () => hostPlatform.readComputer();
