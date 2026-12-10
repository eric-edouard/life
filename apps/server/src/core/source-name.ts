import { z } from "zod";
import { AGENT_WORD } from "./life-names";

/** Every source's name in schema/wire order (the one dependency-safe source inventory driving `SourceName` and `Settings`). */
export const SOURCE_NAMES = [
  "voice",
  "line",
  "instagram",
  "messenger",
  "linkedin",
  "telegram",
  "whatsapp",
  "imessage",
  "phone",
  "mail",
  "gmail",
  "github",
  "git",
  "screen",
  "apple-health",
  "photos",
  "notes",
  "claude",
  "chatgpt",
  "told-life",
  AGENT_WORD,
] as const;

/** Where a unit or an observation comes from. */
export const SourceName = z.enum(SOURCE_NAMES);

export type SourceName = z.infer<typeof SourceName>;
