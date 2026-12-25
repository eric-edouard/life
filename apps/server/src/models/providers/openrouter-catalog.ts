// Live OpenRouter catalog discovery & ZDR host selection: public GETs to openrouter.ai (no API key, no user data),
// cached in memory for 1 hour via `clock()`. Never throws or blocks offline: Flash falls back to vetted static hosts.
import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { FLASH_MODEL } from "../../core/model-selection";
import type { OpenRouterSpeed } from "../../core/settings";

export { FLASH_MODEL as DEFAULT_OPENROUTER_MODEL } from "../../core/model-selection";

const STATIC_FLASH_CHEAP_HOSTS = ["deepinfra/fp8", "morph/fp8"] as const;
const STATIC_FLASH_FAST_HOSTS = [
  "modal/fast",
  "fireworks/ultrafast",
  "deepinfra/fp8",
  "morph/fp8",
] as const;

const LIMITS = {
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
const VALID_HOST = /^[a-z0-9][a-z0-9._/-]*$/iu;
/** Providers excluded from OpenRouter ZDR routing so no data goes to Anthropic or OpenAI. */
const EXCLUDED_ZDR_PROVIDERS = new Set(["anthropic", "openai"]);
export const isExcludedZdrHost = (tag: string): boolean =>
  EXCLUDED_ZDR_PROVIDERS.has(tag.split("/")[0]?.toLowerCase() ?? "");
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

interface TokenPricing {
  inputPerM: number;
  outputPerM: number;
}

interface OpenRouterModelEntry extends TokenPricing {
  contextLength: number;
  created: number;
  id: string;
  name: string;
}

interface OpenRouterEndpointEntry extends TokenPricing {
  cacheReadPerM: number;
  contextLength: number;
  isFast: boolean;
  isFp8: boolean;
  isZdr: boolean;
  maxOutputTokens?: number;
  tag: string;
}

interface OpenRouterCatalogSnapshot {
  endpointsByModel: Map<string, OpenRouterEndpointEntry[]>;
  fetchedAt: number;
  models: OpenRouterModelEntry[];
  zdrByModel: Map<string, Set<string>>;
}

interface ResolvedOpenRouterHosts {
  concreteModel: string;
  hosts: string[];
  inputPerM?: number;
  isStaticFallback: boolean;
  outputPerM?: number;
}

type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{ json: () => Promise<unknown>; ok: boolean }>;

type RawRecord = Record<string, unknown>;

const RawRecordSchema = z.record(z.string(), z.unknown());
const DataArrayPayload = z.object({
  data: z.array(RawRecordSchema).optional(),
});
const EndpointsPayload = z.object({
  data: z.object({ endpoints: z.array(RawRecordSchema).optional() }).optional(),
});
const StringArraySchema = z.array(z.string());

let cachedCatalog: OpenRouterCatalogSnapshot | undefined;

const stringOf = (value: unknown): string | undefined =>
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
const blendedPerM = (pricing: TokenPricing): number =>
  (LIMITS.blendedInputWeight * pricing.inputPerM + pricing.outputPerM) /
  LIMITS.blendedWeightTotal;

const toPerM = (raw: string | undefined): number => {
  const amount = Number(raw ?? 0);
  return Number.isFinite(amount) && amount >= 0 ? amount * LIMITS.million : 0;
};

/** Privacy: public catalog GET to openrouter.ai (no API key, no user data); off unless engine is openrouter (SECURITY.md, "What leaves the Mac"). */
const fetchJson = async (
  url: string,
  fetcher: FetchLike = fetch
): Promise<unknown> => {
  const res = await fetcher(url, {
    signal: AbortSignal.timeout(LIMITS.fetchTimeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${String(res.ok)}`);
  }
  return await res.json();
};

const parseModelEntry = (row: RawRecord): OpenRouterModelEntry | undefined => {
  const id = stringOf(row.id);
  const ctx = numberOf(row[WIRE_KEYS.contextLength]) ?? 0;
  const mods = stringListOf(
    recordOf(row.architecture)?.[WIRE_KEYS.inputModalities]
  );
  const params = stringListOf(row[WIRE_KEYS.supportedParameters]);
  const isEligible =
    isNonEmptyString(id) &&
    ctx >= LIMITS.minContextTokens &&
    mods.includes("text") &&
    mods.includes("image") &&
    params.includes("reasoning");
  if (!(isNonEmptyString(id) && isEligible)) {
    return undefined;
  }
  const pricing = recordOf(row.pricing);
  return {
    contextLength: ctx,
    created: numberOf(row.created) ?? 0,
    id,
    inputPerM: toPerM(stringOf(pricing?.prompt)),
    name: stringOf(row.name) ?? id,
    outputPerM: toPerM(stringOf(pricing?.completion)),
  };
};

const parseEligibleModels = (
  rawModels: readonly RawRecord[],
  zdrByModel: Map<string, Set<string>>
): OpenRouterModelEntry[] => {
  const entries = rawModels
    .map(parseModelEntry)
    .filter((entry): entry is OpenRouterModelEntry => entry !== undefined);
  return entries.filter((entry) => (zdrByModel.get(entry.id)?.size ?? 0) > 0);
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
    !isExcludedZdrHost(tag) &&
    zdrTags.has(tag) &&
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
    isZdr: true,
    ...(maxOut === undefined ? {} : { maxOutputTokens: maxOut }),
    outputPerM: toPerM(stringOf(pricing?.completion)),
    tag,
  };
};

const parseEndpoints = (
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
    !isExcludedZdrHost(tag)
  ) {
    const set = zdrByModel.get(modelId) ?? new Set<string>();
    set.add(tag);
    zdrByModel.set(modelId, set);
  }
};

const parseZdrByModel = (
  rows: readonly RawRecord[]
): Map<string, Set<string>> => {
  const zdrByModel = new Map<string, Set<string>>();
  for (const row of rows) {
    addZdrRow(zdrByModel, row);
  }
  return zdrByModel;
};

/** Read the cached OpenRouter catalog snapshot if fresh (synchronous, never hits network). */
const cachedOpenRouterCatalog = (): OpenRouterCatalogSnapshot | undefined => {
  if (!cachedCatalog) {
    return undefined;
  }
  const age = clock().getTime() - cachedCatalog.fetchedAt;
  if (age < 0 || age > LIMITS.catalogTtlMs) {
    return undefined;
  }
  return cachedCatalog;
};

const fetchCatalogSnapshot = async (
  fetcher: FetchLike
): Promise<OpenRouterCatalogSnapshot> => {
  const [modelsRaw, zdrRaw] = await Promise.all([
    fetchJson("https://openrouter.ai/api/v1/models", fetcher),
    fetchJson("https://openrouter.ai/api/v1/endpoints/zdr", fetcher),
  ]);
  const zdrByModel = parseZdrByModel(DataArrayPayload.parse(zdrRaw).data ?? []);
  return {
    endpointsByModel: new Map(),
    fetchedAt: clock().getTime(),
    models: parseEligibleModels(
      DataArrayPayload.parse(modelsRaw).data ?? [],
      zdrByModel
    ),
    zdrByModel,
  };
};

/** Fetch (or return cached) OpenRouter models + ZDR map; returns undefined offline, never throws. */
const readOpenRouterCatalog = async (
  fetcher: FetchLike = fetch
): Promise<OpenRouterCatalogSnapshot | undefined> => {
  const fresh = cachedOpenRouterCatalog();
  if (fresh) {
    return fresh;
  }
  try {
    cachedCatalog = await fetchCatalogSnapshot(fetcher);
    return cachedCatalog;
  } catch {
    return undefined;
  }
};

const fetchModelEndpoints = async (
  concrete: string,
  zdrTags: Set<string>,
  fetcher: FetchLike
): Promise<OpenRouterEndpointEntry[] | undefined> => {
  try {
    const payload = EndpointsPayload.parse(
      await fetchJson(
        `https://openrouter.ai/api/v1/models/${concrete}/endpoints`,
        fetcher
      )
    );
    return parseEndpoints(payload.data?.endpoints ?? [], zdrTags);
  } catch {
    return undefined;
  }
};

/** Ensure endpoints for `model` are loaded into `catalog`. */
const ensureModelEndpoints = async (
  model: string,
  catalog: OpenRouterCatalogSnapshot,
  fetcher: FetchLike = fetch
): Promise<OpenRouterEndpointEntry[] | undefined> => {
  if (!catalog.models.some((entry) => entry.id === model)) return undefined;
  const concrete = model;
  const existing = catalog.endpointsByModel.get(concrete);
  if (existing) {
    return existing;
  }
  const zdrTags = catalog.zdrByModel.get(concrete);
  const parsed =
    zdrTags && zdrTags.size > 0
      ? await fetchModelEndpoints(concrete, zdrTags, fetcher)
      : undefined;
  if (parsed) {
    catalog.endpointsByModel.set(concrete, parsed);
  }
  return parsed;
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
const selectHostsFromEndpoints = (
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

/**
 * Synchronously resolve ZDR hosts from the cached catalog if warm; offline/cold falls back to static vetted hosts
 * ONLY for Flash models (never sends incompatible Flash hosts for a non-Flash model like Pro).
 */
const openRouterHostsOf = (
  model: string,
  speed: OpenRouterSpeed,
  isFastPreferred = false,
  catalog: OpenRouterCatalogSnapshot | undefined = cachedOpenRouterCatalog()
): ResolvedOpenRouterHosts | undefined => {
  if (catalog) {
    if (!catalog.models.some((entry) => entry.id === model)) return undefined;
    const concrete = model;
    const endpoints = catalog.endpointsByModel.get(concrete);
    const picked = endpoints
      ? selectHostsFromEndpoints(endpoints, speed, isFastPreferred)
      : undefined;
    if (picked) {
      return {
        concreteModel: concrete,
        hosts: picked.hosts,
        inputPerM: picked.primary?.inputPerM,
        isStaticFallback: false,
        outputPerM: picked.primary?.outputPerM,
      };
    }
  }
  if (model === FLASH_MODEL) {
    return {
      concreteModel: model,
      hosts: [
        ...(isFastPreferred || speed === "fastest"
          ? STATIC_FLASH_FAST_HOSTS
          : STATIC_FLASH_CHEAP_HOSTS),
      ],
      isStaticFallback: true,
    };
  }
  return undefined;
};

/** Asynchronously resolve ZDR hosts (warming the 1h catalog cache if cold). */
const readOpenRouterHosts = async (
  model: string,
  speed: OpenRouterSpeed,
  isFastPreferred = false,
  fetcher: FetchLike = fetch
): Promise<ResolvedOpenRouterHosts | undefined> => {
  const catalog = await readOpenRouterCatalog(fetcher);
  if (catalog) {
    await ensureModelEndpoints(model, catalog, fetcher);
  }
  return openRouterHostsOf(model, speed, isFastPreferred, catalog);
};

const fmtUsd = (amount: number): string =>
  amount < LIMITS.subDimeUsd
    ? `$${amount.toFixed(LIMITS.subDimeDecimals)}`
    : `$${amount.toFixed(LIMITS.standardUsdDecimals)}`;

const hostLineOf = (resolved: ResolvedOpenRouterHosts | undefined): string => {
  if (!resolved) {
    return "Resolves ZDR hosts automatically when online";
  }
  const hosts = resolved.hosts.slice(0, LIMITS.captionHostLimit).join(", ");
  if (resolved.inputPerM === undefined || resolved.outputPerM === undefined) {
    return hosts;
  }
  return `${hosts} · ${fmtUsd(resolved.inputPerM)} in / ${fmtUsd(resolved.outputPerM)} out per 1M`;
};

/** Live zero-retention host caption for the single Flash model. */
const openRouterSettingOverlay = (
  currentSpeed: OpenRouterSpeed,
  catalog: OpenRouterCatalogSnapshot | undefined
) => {
  const activeModel = FLASH_MODEL;
  const resolved = openRouterHostsOf(activeModel, currentSpeed, false, catalog);
  const fastResolved = openRouterHostsOf(
    activeModel,
    currentSpeed,
    true,
    catalog
  );
  const hostLine = hostLineOf(resolved);
  const fastHost = fastResolved?.hosts[0];
  const interactiveSuffix =
    fastHost !== undefined && fastHost !== resolved?.hosts[0]
      ? ` · Interactive: ${fastHost}`
      : "";
  return {
    speedCaption: resolved
      ? `Memory: ${hostLine}${interactiveSuffix}`
      : hostLine,
  };
};

export type {
  OpenRouterCatalogSnapshot,
  OpenRouterEndpointEntry,
  OpenRouterModelEntry,
  ResolvedOpenRouterHosts,
};
export {
  ensureModelEndpoints,
  openRouterHostsOf,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
  readOpenRouterHosts,
};
