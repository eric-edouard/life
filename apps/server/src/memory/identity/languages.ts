import { settings } from "../../core/settings";
import { readOwnerEntry } from "./read-truth";

// His languages (spec §6.1): `languages` on his truth entry, what he reads without help. Anything else is translated
// into his memory language. No value, nothing translated: never "everything", which would pay to turn English into
// English.

const NAMES = new Intl.DisplayNames("en", {
  fallback: "none",
  type: "language",
});

/** A language's base: `fr` for `fr-CA`. */
export const baseLanguageOf = (tag: string) =>
  (tag.split("-")[0] ?? tag).toLowerCase();

/** A BCP 47 code's English name: `French` for `fr`; the code itself when it has none. Pure. */
export const languageNameOf = (code: string) => NAMES.of(code) ?? code;

/** Every two-letter code's English name, read back: the memory language's names ("English", "Thai") to their codes. */
const CODES = new Map(
  Array.from({ length: 26 * 26 }, (_, i) =>
    String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))
  ).flatMap((code) => {
    const name = NAMES.of(code);
    return name ? [[name.toLowerCase(), code] as const] : [];
  })
);

/** A language name as the memory language setting holds it ("English") to its BCP 47 code; undefined for a name with none. Pure. */
export const languageCodeOf = (name: string) =>
  CODES.get(name.trim().toLowerCase());

/** His languages from his truth entry, read now; undefined while it has none. */
export const readOwnerLanguages = () => readOwnerEntry()?.languages;

/** The code translations go into: his memory language's. */
// ponytail: English when the setting names a language with no code; a picker that stores codes would end the guess.
export const readTranslateInto = () =>
  languageCodeOf(settings().memoryLanguage) ?? "en";

/** Whether a text in `lang` is translated for him: he has languages and `lang`'s base is none of theirs. */
export const isTranslated = (
  lang: string,
  owner: readonly string[] | undefined = readOwnerLanguages()
) =>
  owner !== undefined &&
  !owner.map(baseLanguageOf).includes(baseLanguageOf(lang));
