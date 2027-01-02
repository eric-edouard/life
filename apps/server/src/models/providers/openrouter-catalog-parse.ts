import { z } from "zod";

import { HOUR } from "../../core/clock";
import type { OpenRouterSpeed } from "../../core/settings";

export const STATIC_FLASH_CHEAP_HOSTS = ["deepinfra/fp8", "morph/fp8"] as const;
export const STATIC_FLASH_FAST_HOSTS = [
  "modal/fast",
  "fireworks/ultrafast",
  "deepinfra/fp8",
  "morph/fp8",
] as const;

export const LIMITS = {
  blendedInputWeight: 3,
  blendedWeightTotal: 4,
  captionHostLimit: 2,
  catalogTtlMs: HOUR,
  fetchTimeoutMs: 5000,
  maxHostsPerTier: 3,
  million: 1_000_000,
  minContextTokens: 200_000,
  minOutputTokens: 16_384,
  standardUsdDecimals: 2,
  subDimeDecimals: 3,
  subDimeUsd: 0.1,
} as const;

/** Strict host-tag validator: rejects routing separators (`@`, `=`, `,`, `:`, whitespace). */
export const VALID_HOST = /^[a-z0-9][a-z0-9._/-]*$/iu;
const FAST_TAG = /(?:^|\/)(?:fast|ultrafast)(?:$|\/)/iu;
const WIRE_KEYS = {
  contextLength: "context_length",
  inputCacheRead: "input_cache_read",
  inputModalities: "input_modalities",
  maxCompletionTokens: "max_completion_tokens",
  modelId: "model_id",
  serviceTier: "service_tier",
  supportedParameters: "supported_parameters",
} as const;

export interface TokenPricing {
  inputPerM: number;
  outputPerM: number;
}

export interface OpenRouterModelEntry extends TokenPricing {
  hasTools?: boolean;
  contextLength: number;
  maxOutputTokens?: number;
  created: number;
  id: string;
  name: string;
}

export interface OpenRouterEndpointEntry extends TokenPricing {
  cacheReadPerM: number;
  contextLength: number;
  isFast: boolean;
  isFp8: boolean;
  isZdr: boolean;
  maxOutputTokens?: number;
  /** The name OpenRouter's reply gives this host, which can differ from its tag (`google-vertex`: "Google"). */
  servedAs?: string;
  tag: string;
}

export interface OpenRouterCatalogSnapshot {
  endpointsByModel: Map<string, OpenRouterEndpointEntry[]>;
  fetchedAt: number;
  models: OpenRouterModelEntry[];
  flagged: Set<string>;
  zdrByModel: Map<string, Set<string>>;
}

export interface ResolvedOpenRouterHosts {
  concreteModel: string;
  hosts: string[];
  inputPerM?: number;
  isStaticFallback: boolean;
  outputPerM?: number;
}

export type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{ json: () => Promise<unknown>; ok: boolean }>;

export type RawRecord = Record<string, unknown>;

const RawRecordSchema = z.record(z.string(), z.unknown());
export const DataArrayPayload = z.object({
  data: z.array(RawRecordSchema),
});
export const EndpointsPayload = z.object({
  data: z.object({ endpoints: z.array(RawRecordSchema).optional() }).optional(),
});
const StringArraySchema = z.array(z.string());

export const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const numberOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const recordOf = (value: unknown): RawRecord | undefined => {
  const parsed = RawRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const stringListOf = (value: unknown): string[] => {
  const parsed = StringArraySchema.safeParse(value);
  return parsed.success ? parsed.data : [];
};

const isNonEmptyString = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0;

/** Blended price per 1M tokens (3:1 input:output typical for memory and agent turns). */
export const blendedPerM = (pricing: TokenPricing): number =>
  (LIMITS.blendedInputWeight * pricing.inputPerM + pricing.outputPerM) /
  LIMITS.blendedWeightTotal;

const toPerM = (raw: string | undefined): number => {
  const amount = Number(raw ?? 0);
  return Number.isFinite(amount) && amount >= 0 ? amount * LIMITS.million : 0;
};

export const parseModelEntry = (
  row: RawRecord
): OpenRouterModelEntry | undefined => {
  const id = stringOf(row.id);
  const top = recordOf(row.top_provider);
  const ctx = numberOf(row[WIRE_KEYS.contextLength]) ?? 0;
  const mods = stringListOf(
    recordOf(row.architecture)?.[WIRE_KEYS.inputModalities]
  );
  const params = stringListOf(row[WIRE_KEYS.supportedParameters]);
  const isEligible =
    isNonEmptyString(id) &&
    /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/iu.test(id) &&
    !/:(?:batch|free)$/u.test(id) &&
    ctx >= LIMITS.minContextTokens &&
    mods.includes("text") &&
    mods.includes("image") &&
    params.includes("reasoning");
  if (!(isNonEmptyString(id) && isEligible)) {
    return undefined;
  }
  const pricing = recordOf(row.pricing);
  return {
    hasTools: params.includes("tools"),
    contextLength: ctx,
    maxOutputTokens: numberOf(top?.[WIRE_KEYS.maxCompletionTokens]),
    created: numberOf(row.created) ?? 0,
    id,
    inputPerM: toPerM(stringOf(pricing?.prompt)),
    name: stringOf(row.name) ?? id,
    outputPerM: toPerM(stringOf(pricing?.completion)),
  };
};

const parseEndpointEntry = (
  ep: RawRecord,
  zdrTags: Set<string>
): OpenRouterEndpointEntry | undefined => {
  const tag = stringOf(ep.tag);
  const status = numberOf(ep.status);
  const ctx = numberOf(ep[WIRE_KEYS.contextLength]) ?? 0;
  const maxOut = numberOf(ep[WIRE_KEYS.maxCompletionTokens]);
  const params = stringListOf(ep[WIRE_KEYS.supportedParameters]);
  const isHealthy =
    isNonEmptyString(tag) &&
    VALID_HOST.test(tag) &&
    (status === undefined || status === 0) &&
    ctx >= LIMITS.minContextTokens &&
    (maxOut === undefined || maxOut >= LIMITS.minOutputTokens) &&
    params.includes("reasoning");
  if (!(isNonEmptyString(tag) && isHealthy)) {
    return undefined;
  }
  const pricing = recordOf(ep.pricing);
  return {
    cacheReadPerM: toPerM(stringOf(pricing?.[WIRE_KEYS.inputCacheRead])),
    contextLength: ctx,
    inputPerM: toPerM(stringOf(pricing?.prompt)),
    isFast:
      FAST_TAG.test(tag) || stringOf(ep[WIRE_KEYS.serviceTier]) === "priority",
    isFp8: stringOf(ep.quantization)?.toLowerCase() === "fp8",
    isZdr: zdrTags.has(tag),
    ...(maxOut === undefined ? {} : { maxOutputTokens: maxOut }),
    outputPerM: toPerM(stringOf(pricing?.completion)),
    servedAs: stringOf(ep.provider_name),
    tag,
  };
};

export const parseEndpoints = (
  rawEndpoints: readonly RawRecord[],
  zdrTags: Set<string>
): OpenRouterEndpointEntry[] =>
  rawEndpoints
    .map((ep): OpenRouterEndpointEntry | undefined =>
      parseEndpointEntry(ep, zdrTags)
    )
    .filter((entry): entry is OpenRouterEndpointEntry => entry !== undefined);

const addZdrRow = (
  zdrByModel: Map<string, Set<string>>,
  row: RawRecord
): void => {
  const modelId = stringOf(row[WIRE_KEYS.modelId]);
  const tag = stringOf(row.tag);
  if (
    isNonEmptyString(modelId) &&
    isNonEmptyString(tag) &&
    VALID_HOST.test(tag) &&
    // OpenRouter lists hosts that may keep prompts for abuse checks here too: only an explicit no passes.
    row.safety_retention === false
  ) {
    const set = zdrByModel.get(modelId) ?? new Set<string>();
    set.add(tag);
    zdrByModel.set(modelId, set);
  }
};

export const parseZdrByModel = (
  rows: readonly RawRecord[]
): Map<string, Set<string>> => {
  const zdrByModel = new Map<string, Set<string>>();
  for (const row of rows) {
    addZdrRow(zdrByModel, row);
  }
  return zdrByModel;
};

const uniqueEndpointsOf = (
  entries: readonly OpenRouterEndpointEntry[]
): OpenRouterEndpointEntry[] => {
  const seen = new Set<string>();
  return entries.filter((entry): boolean => {
    if (seen.has(entry.tag)) {
      return false;
    }
    seen.add(entry.tag);
    return true;
  });
};

const pickEndpointsBySpeed = (
  all: readonly OpenRouterEndpointEntry[],
  speed: OpenRouterSpeed,
  isFastPreferred: boolean
): OpenRouterEndpointEntry[] => {
  const fp8 = all.filter((entry): boolean => entry.isFp8);
  const balanced = (fp8.length > 0 ? fp8 : all).slice(
    0,
    LIMITS.maxHostsPerTier
  );
  if (isFastPreferred || speed === "fastest") {
    const fastOnly = all
      .filter((entry): boolean => entry.isFast)
      .slice(0, LIMITS.maxHostsPerTier);
    return uniqueEndpointsOf([...fastOnly, ...balanced]);
  }
  return speed === "cheapest" ? all.slice(0, LIMITS.maxHostsPerTier) : balanced;
};

/** Pure host selection from already-loaded endpoints for `model` and `speed`. */
export const selectHostsFromEndpoints = (
  endpoints: readonly OpenRouterEndpointEntry[],
  speed: OpenRouterSpeed,
  isFastPreferred = false
): { hosts: string[]; primary?: OpenRouterEndpointEntry } | undefined => {
  if (endpoints.length === 0) {
    return undefined;
  }
  const all = endpoints.toSorted(
    (a: OpenRouterEndpointEntry, b: OpenRouterEndpointEntry): number =>
      blendedPerM(a) - blendedPerM(b)
  );
  const picked = pickEndpointsBySpeed(all, speed, isFastPreferred);
  return picked.length > 0
    ? { hosts: picked.map((entry): string => entry.tag), primary: picked[0] }
    : undefined;
};
