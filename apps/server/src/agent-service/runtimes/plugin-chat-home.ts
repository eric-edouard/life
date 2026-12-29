import { join } from "node:path";

import { z } from "zod";

import { LIFE_STATE_DIR } from "../../core/paths";

/** The side chat's own folder: its record, its Pi home and its sessions, apart from every other agent's. */
export const chatHome = join(LIFE_STATE_DIR, "plugin-chat");
/** Temporary scratch folder inside `chatHome` for PDF text extraction, emptied at start and on Delete. */
export const chatTmpDir = join(chatHome, "tmp");
export const chatInstance = "plugin-chat";
export const ChatModel = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
});
export type ChatModel = z.infer<typeof ChatModel>;

export interface ChatModelDisplay {
  id: string;
  name: string;
  detail?: string;
  variant?: string;
  family: string;
  takesPictures: boolean;
}

const KNOWN_WORDS: Readonly<Record<string, string>> = {
  ai: "AI",
  claude: "Claude",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  gemma: "Gemma",
  glm: "GLM",
  gpt: "GPT",
  grok: "Grok",
  kimi: "Kimi",
  llama: "Llama",
  llm: "LLM",
  minimax: "MiniMax",
  mistral: "Mistral",
  mixtral: "Mixtral",
  nemotron: "Nemotron",
  nova: "Nova",
  oss: "OSS",
  phi: "Phi",
  qwen: "Qwen",
  sonar: "Sonar",
  step: "Step",
  vl: "VL",
  xl: "XL",
  xxl: "XXL",
};

const BUILD_WORDS = new Set([
  "abliterated",
  "alpha",
  "base",
  "beta",
  "bf16",
  "exp",
  "experimental",
  "fp16",
  "fp8",
  "hf",
  "instruct",
  "int4",
  "int8",
  "it",
  "latest",
  "nightly",
  "preview",
  "rc",
  "snapshot",
  "uncensored",
]);

const DETAIL_ALIASES: Readonly<Record<string, string>> = {
  abliterated: "uncensored",
  uncensored: "uncensored",
};

const VARIANT_WORDS: Readonly<Record<string, string>> = {
  floor: "Cheapest",
  nitro: "Fastest",
};

const capitalize = (word: string) => {
  const lower = word.toLowerCase();
  const known = KNOWN_WORDS[lower];
  if (known !== undefined) return known;
  if (/^[a-z]?\d+(?:\.\d+)?[bk]$/iu.test(word)) return word.toUpperCase();
  if (/^[vr]\d+(?:\.\d+)?$/iu.test(word)) return word.toUpperCase();
  return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
};

const isBuildToken = (token: string) => {
  const lower = token.toLowerCase();
  return (
    BUILD_WORDS.has(lower) ||
    /^\d{4,}$/u.test(token) ||
    /^v?\d{4}[-.]\d{2}(?:[-.]\d{2})?$/iu.test(token)
  );
};

const variantOf = (suffix: string) => {
  const lower = suffix.toLowerCase();
  const mapped = VARIANT_WORDS[lower];
  if (mapped !== undefined) return mapped;
  return suffix.split(/[-_]+/u).filter(Boolean).map(capitalize).join(" ");
};

/**
 * Pure display fields for a side-chat model id.
 * The provider's own name wins when given; otherwise the maker before "/" is dropped, tokens split on "-",
 * well-known families capitalised, build words/numbers moved to `detail`, and the ":" suffix mapped to `variant`.
 */
export function displayModelOf(input: {
  id: string;
  name?: string | null;
  takesPictures?: boolean;
}): ChatModelDisplay {
  const id = input.id.trim();
  const colon = id.indexOf(":");
  const family = colon > 0 ? id.slice(0, colon) : id;
  const rawVariant = colon > 0 ? id.slice(colon + 1).trim() : "";
  const variant = rawVariant.length > 0 ? variantOf(rawVariant) : undefined;
  const takesPictures = input.takesPictures === true;
  const given = input.name?.trim();
  if (
    given !== undefined &&
    given.length > 0 &&
    given !== id &&
    given !== family
  ) {
    return {
      id,
      name: given,
      ...(variant !== undefined ? { variant } : {}),
      family,
      takesPictures,
    };
  }
  const slash = family.indexOf("/");
  const base = slash !== -1 ? family.slice(slash + 1) : family;
  const parts = base.split("-").filter(Boolean);
  const first = parts[0];
  if (
    first === undefined ||
    (slash === -1 &&
      parts.length === 1 &&
      !(first.toLowerCase() in KNOWN_WORDS))
  ) {
    return {
      id,
      name: family,
      ...(variant !== undefined ? { variant } : {}),
      family,
      takesPictures,
    };
  }
  const nameParts: string[] = [];
  const detailParts: string[] = [];
  for (const part of parts) {
    if (nameParts.length > 0 && isBuildToken(part)) {
      const normalized = DETAIL_ALIASES[part.toLowerCase()] ?? part;
      if (!detailParts.includes(normalized)) detailParts.push(normalized);
    } else {
      nameParts.push(capitalize(part));
    }
  }
  const rawDetail = detailParts.length > 0 ? detailParts.join(", ") : undefined;
  const detail =
    rawDetail !== undefined && /^[a-z]/u.test(rawDetail)
      ? rawDetail.charAt(0).toUpperCase() + rawDetail.slice(1)
      : rawDetail;
  return {
    id,
    name: nameParts.join(" "),
    ...(detail !== undefined ? { detail } : {}),
    ...(variant !== undefined ? { variant } : {}),
    family,
    takesPictures,
  };
}
