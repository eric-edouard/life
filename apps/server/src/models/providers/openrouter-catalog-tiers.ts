import { FLASH_MODEL } from "../../core/model-selection";
import type { OpenRouterSpeed } from "../../core/settings";
import {
  blendedPerM,
  LIMITS,
  type OpenRouterCatalogSnapshot,
  type ResolvedOpenRouterHosts,
} from "./openrouter-catalog-parse";

/** Intelligence tier surfaced in the model picker (Opus 5.6 spec). */
export type OpenRouterModelTier =
  | "tested"
  | "strong"
  | "good"
  | "light"
  | "unrated";

export interface OpenRouterCatalogModel {
  retention: ReturnType<typeof retentionOf>;
  isAccepted: boolean;
  contextLength: number;
  hostCount: number;
  hosts: string[];
  id: string;
  inputPerM: number;
  isRecommended: boolean;
  maker: string;
  name: string;
  outputPerM: number;
  priceMultiple: number | null;
  tier: OpenRouterModelTier;
}

export function retentionOf(
  catalog: OpenRouterCatalogSnapshot | undefined,
  model: string
): "nothing" | "flagged" | "noPromise" | "unknown" {
  if (catalog?.models.some((m) => m.id === model) !== true) return "unknown";
  if (catalog.zdrByModel.has(model)) return "nothing";
  return catalog.flagged.has(model) ? "flagged" : "noPromise";
}

export const retentionLabel = ({
  name,
  retention,
}: Pick<OpenRouterCatalogModel, "name" | "retention">) =>
  `${name} · ${retention === "nothing" ? "Not normally stored" : retention === "unknown" ? "Couldn't check" : "May keep a copy"}`;

const fmtUsd = (amount: number): string =>
  amount < LIMITS.subDimeUsd
    ? `$${amount.toFixed(LIMITS.subDimeDecimals)}`
    : `$${amount.toFixed(LIMITS.standardUsdDecimals)}`;

export const hostLineOf = (
  resolved: ResolvedOpenRouterHosts | undefined
): string => {
  if (!resolved) {
    return "Life checks available hosts when online";
  }
  const hosts = resolved.hosts.slice(0, LIMITS.captionHostLimit).join(", ");
  if (resolved.inputPerM === undefined || resolved.outputPerM === undefined) {
    return hosts;
  }
  return `${hosts} · ${fmtUsd(resolved.inputPerM)} in / ${fmtUsd(resolved.outputPerM)} out per 1M`;
};

const MAKER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  cohere: "Cohere",
  deepseek: "DeepSeek",
  google: "Google",
  "meta-llama": "Meta",
  minimax: "MiniMax",
  mistralai: "Mistral",
  moonshotai: "Moonshot AI",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  perplexity: "Perplexity",
  qwen: "Qwen",
  "x-ai": "xAI",
  "z-ai": "Z.ai",
};

const makerLabelOf = (id: string): string => {
  const slug = id.split("/")[0]?.toLowerCase() ?? "";
  if (MAKER_LABELS[slug] !== undefined) return MAKER_LABELS[slug];
  return slug
    .split("-")
    .map((part) => (part ? `${part[0]?.toUpperCase()}${part.slice(1)}` : ""))
    .join(" ");
};

export const cleanModelNameOf = (name: string): string => {
  const colon = name.indexOf(": ");
  return colon > 0 && colon < 28 ? name.slice(colon + 2) : name;
};

const STRONG_MODEL_PATTERNS = [
  /^anthropic\/claude-(?:opus|sonnet)/iu,
  /^openai\/gpt-5(?:\.\d+)?(?:$|-(?!mini|nano))/iu,
  /^google\/gemini-(?:[3-9]|2\.5)-(?:pro|hydrogen|ultra)/iu,
  /^moonshotai\/kimi-k(?:3|2\.5)/iu,
  /^deepseek\/deepseek-(?:v4(?:\.\d+)?-pro|r[1-9]|v3\.\d+)/iu,
  /^qwen\/qwen3-(?:max|235b|coder-plus)/iu,
  /^x-ai\/grok-(?:[4-9]|3(?!-mini))/iu,
  /^z-ai\/glm-(?:[5-9]|4\.7)/iu,
];

const GOOD_MODEL_PATTERNS = [
  /^anthropic\/claude-haiku/iu,
  /^openai\/gpt-5(?:\.\d+)?-mini/iu,
  /^google\/gemini-(?:[3-9]|2\.5)-flash/iu,
  /^deepseek\/deepseek-v4/iu,
  /^qwen\/qwen3-(?:32b|30b|coder)/iu,
  /^mistralai\/mistral-(?:large|medium)/iu,
  /^minimax\/minimax-m/iu,
];

const LIGHT_MODEL_PATTERNS = [/(?:nano|lite|8b|7b|4b|3b|1b|small|micro)/iu];

const tierOfModel = (id: string): OpenRouterModelTier => {
  if (id === FLASH_MODEL) return "tested";
  if (STRONG_MODEL_PATTERNS.some((p) => p.test(id))) return "strong";
  if (GOOD_MODEL_PATTERNS.some((p) => p.test(id))) return "good";
  if (LIGHT_MODEL_PATTERNS.some((p) => p.test(id))) return "light";
  return "unrated";
};

const TIER_RANK: Record<OpenRouterModelTier, number> = {
  tested: 0,
  strong: 1,
  good: 2,
  light: 3,
  unrated: 4,
};

/** Fallback baseline blended $/1M for Flash when the live catalog is offline. */
const FALLBACK_FLASH_BLENDED_PER_M = 0.225;

export function buildOpenRouterCatalogList(
  catalog: OpenRouterCatalogSnapshot | undefined,
  active: string,
  accepted: readonly string[],
  speed: OpenRouterSpeed,
  resolveHosts: (
    model: string,
    speed: OpenRouterSpeed,
    isFastPreferred: boolean,
    catalog: OpenRouterCatalogSnapshot | undefined,
    accepted: boolean
  ) => ResolvedOpenRouterHosts | undefined
): OpenRouterCatalogModel[] {
  const models = [...(catalog?.models ?? [])];
  if (!catalog)
    models.push({
      id: FLASH_MODEL,
      name: "DeepSeek V4.1 Flash",
      created: 0,
      contextLength: 1_048_576,
      inputPerM: 0.14,
      outputPerM: 0.48,
    });
  if (!models.some((m) => m.id === active))
    models.push({
      id: active,
      name: active,
      created: 0,
      contextLength: 0,
      inputPerM: 0,
      outputPerM: 0,
    });
  const flashEntry = models.find((m) => m.id === FLASH_MODEL);
  const flashBlended =
    flashEntry !== undefined
      ? Math.max(blendedPerM(flashEntry), 0.001)
      : FALLBACK_FLASH_BLENDED_PER_M;

  return models
    .map((m): OpenRouterCatalogModel => {
      const retention = retentionOf(catalog, m.id);
      const isAccepted = accepted.includes(m.id);
      // Count only verified, permitted hosts. A public retention row alone says nothing about health.
      const hosts =
        resolveHosts(m.id, speed, false, catalog, isAccepted)?.hosts ?? [];
      const blended = blendedPerM(m);
      const multiple =
        m.id === FLASH_MODEL
          ? 1
          : blended > 0
            ? Math.round((blended / flashBlended) * 10) / 10
            : null;
      return {
        contextLength: m.contextLength,
        hostCount: hosts.length,
        retention,
        isAccepted,
        hosts,
        id: m.id,
        inputPerM: m.inputPerM,
        isRecommended: m.id === FLASH_MODEL,
        maker: makerLabelOf(m.id),
        name: cleanModelNameOf(m.name),
        outputPerM: m.outputPerM,
        priceMultiple: multiple,
        tier: tierOfModel(m.id),
      };
    })
    .toSorted((a, b) => {
      const tierDiff = TIER_RANK[a.tier] - TIER_RANK[b.tier];
      if (tierDiff !== 0) return tierDiff;
      return (
        (a.priceMultiple ?? Number.MAX_SAFE_INTEGER) -
        (b.priceMultiple ?? Number.MAX_SAFE_INTEGER)
      );
    });
}
