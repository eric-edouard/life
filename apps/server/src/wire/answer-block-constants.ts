import { z } from "zod";

/** The catalog's version: the phone says which it draws (`MainSessionAsk.catalog`); a kind newer than that is dropped. */
export const CATALOG = 8;

/** Visual block limits in UTF-8 bytes (aligned with `AnswerBlocks.swift` on iOS). */
export const VISUAL_HTML_MAX_BYTES = 64_000;
export const VISUAL_FALLBACK_MAX_BYTES = 1_000;
export const VISUAL_REFS_MAX = 20;

export const LIFE = "life:";

/** A file's name as his phone saves it: no folder in it. */
export const FileName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^/\\\p{Cc}]+$/u);

/** The pages Settings holds on his phone itself (`PhonePage`, `Life/Settings/PhonePages.swift`). */
export const PHONE_PAGES = [
  "permissions",
  "connection",
  "diagnostics",
  "phone-backup",
  "pair",
] as const;
