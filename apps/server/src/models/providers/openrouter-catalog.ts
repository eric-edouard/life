// Live OpenRouter catalog discovery & ZDR host selection: public GETs to openrouter.ai (no API key, no user data),
// cached in memory for 1 hour via `clock()`. Never throws or blocks offline: Flash falls back to vetted static hosts.
import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import type { OpenRouterSpeed } from "../../core/settings";
import { OPENROUTER_MODEL_PATTERN } from "../../core/settings";

const DEFAULT_OPENROUTER_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const AUTO_FLASH_ALIAS = "~deepseek/deepseek-flash-latest";
const AUTO_PRO_ALIAS = "~deepseek/deepseek-pro-latest";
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
  maxModelChoices: 5,
  million: 1_000_000,
  minContextTokens: 1_048_576,
  minOutputTokens: 131_072,
  standardUsdDecimals: 2,
  subDimeDecimals: 3,
  subDimeUsd: 0.1,
} as const;

/** Strict host-tag validator: rejects routing separators (`@`, `=`, `,`, `:`, whitespace). */
const VALID_HOST = /^[a-z0-9][a-z0-9._/-]*$/iu;
const FAST_TAG = /(?:^|\/)(?:fast|ultrafast)(?:$|\/)/iu;
const FLASH_MODEL = /deepseek-(?:v4(?:\.\d+)?-)?flash/iu;
const PRO_MODEL = /deepseek-(?:v4(?:\.\d+)?-)?pro/iu;
const SNAPSHOT_SUFFIX = /-(?<snapshot>\d{4})$/u;
const DEEPSEEK_PREFIX = /^~?deepseek\//u;

const WIRE_KEYS = {
  contextLength: "context_length",
  inputCacheRead: "input_cache_read",
  inputModalities: "input_modalities",
  maxCompletionTokens: "max_completion_tokens",
  modelId: "model_id",
  serviceTier: "service_tier",
  supportedParameters: "supported_parameters",
} as const;

const FIXED_LABELS: Readonly<Record<string, string>> = {
  [AUTO_FLASH_ALIAS]: "Auto-latest Flash",
  [AUTO_PRO_ALIAS]: "Auto-latest Pro",
  [DEFAULT_OPENROUTER_MODEL]: "Flash 1214 (default)",
};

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

interface SettingChoice {
  label: string;
  value: unknown;
}

interface OpenRouterOverlay {
  modelCaption: string;
  modelChoices: SettingChoice[];
  speedCaption: string;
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

/** Whether `model` belongs to the DeepSeek Flash family (compatible with vetted static Flash hosts). */
const isFlashModel = (model: string): boolean => FLASH_MODEL.test(model);

/** Blended price per 1M tokens (3:1 input:output typical for memory and agent turns). */
const blendedPerM = (pricing: TokenPricing): number =>
  (LIMITS.blendedInputWeight * pricing.inputPerM + pricing.outputPerM) /
  LIMITS.blendedWeightTotal;

const toPerM = (raw: string | undefined): number => {
  const amount = Number(raw ?? 0);
  return Number.isFinite(amount) && amount >= 0 ? amount * LIMITS.million : 0;
};

/** Resolve an auto-latest alias (`~deepseek/deepseek-{flash,pro}-latest`) to its concrete target model in `models`. */
const concreteModelOf = (
  model: string,
  models: readonly OpenRouterModelEntry[]
): string => {
  if (!model.startsWith("~")) {
    return model;
  }
  const isPro = PRO_MODEL.test(model);
  const candidates = models
    .filter(
      (entry): boolean =>
        !entry.id.startsWith("~") &&
        (isPro ? PRO_MODEL.test(entry.id) : FLASH_MODEL.test(entry.id))
    )
    .toSorted(
      (a: OpenRouterModelEntry, b: OpenRouterModelEntry): number =>
        b.created - a.created
    );
  return candidates[0]?.id ?? (isPro ? model : DEFAULT_OPENROUTER_MODEL);
};

/** Compact, unique pill label for an OpenRouter DeepSeek model slug. */
const shortModelLabelOf = (model: string): string => {
  const fixed = FIXED_LABELS[model];
  if (fixed !== undefined) {
    return fixed;
  }
  const snap = SNAPSHOT_SUFFIX.exec(model)?.groups?.snapshot;
  if (FLASH_MODEL.test(model)) {
    return snap === undefined
      ? model.replace("deepseek/deepseek-", "")
      : `Flash ${snap}`;
  }
  if (PRO_MODEL.test(model)) {
    return snap === undefined
      ? model.replace("deepseek/deepseek-", "")
      : `Pro ${snap}`;
  }
  return model.replace(DEEPSEEK_PREFIX, "");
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
    OPENROUTER_MODEL_PATTERN.test(id) &&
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
  const concrete = entries
    .filter(
      (entry): boolean =>
        !entry.id.startsWith("~") && (zdrByModel.get(entry.id)?.size ?? 0) > 0
    )
    .toSorted(
      (a: OpenRouterModelEntry, b: OpenRouterModelEntry): number =>
        b.created - a.created
    );
  const validAliases = entries.filter((entry): boolean => {
    if (!entry.id.startsWith("~")) {
      return false;
    }
    const target = concreteModelOf(entry.id, concrete);
    return (zdrByModel.get(target)?.size ?? 0) > 0;
  });
  return [...concrete, ...validAliases];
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
    VALID_HOST.test(tag)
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

/** Ensure endpoints for `model` (after alias resolution) are loaded into `catalog`. */
const ensureModelEndpoints = async (
  model: string,
  catalog: OpenRouterCatalogSnapshot,
  fetcher: FetchLike = fetch
): Promise<OpenRouterEndpointEntry[] | undefined> => {
  const concrete = concreteModelOf(model, catalog.models);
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
    const concrete = concreteModelOf(model, catalog.models);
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
  if (isFlashModel(model)) {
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

const orderedModelIdsOf = (
  catalog: OpenRouterCatalogSnapshot | undefined
): string[] => {
  if (!catalog) {
    return [AUTO_FLASH_ALIAS];
  }
  const hasAutoFlash = catalog.models.some(
    (entry): boolean => entry.id === AUTO_FLASH_ALIAS
  );
  return [
    ...(hasAutoFlash ? [AUTO_FLASH_ALIAS] : []),
    ...catalog.models.map((entry): string => entry.id),
  ];
};

const modelChoicesOf = (
  currentModel: string | undefined,
  catalog: OpenRouterCatalogSnapshot | undefined,
  defaultValue: unknown
): SettingChoice[] => {
  const defaultLabel = shortModelLabelOf(DEFAULT_OPENROUTER_MODEL);
  const choices: SettingChoice[] = [
    { label: defaultLabel, value: defaultValue },
  ];
  const seenValues = new Set<string>([DEFAULT_OPENROUTER_MODEL]);
  const seenLabels = new Set<string>([defaultLabel]);
  const append = (id: string, isBounded: boolean): void => {
    if (
      seenValues.has(id) ||
      (isBounded && choices.length >= LIMITS.maxModelChoices)
    ) {
      return;
    }
    const base = shortModelLabelOf(id);
    const label = seenLabels.has(base) ? id : base;
    seenValues.add(id);
    seenLabels.add(label);
    choices.push({ label, value: id });
  };
  for (const id of orderedModelIdsOf(catalog)) {
    append(id, true);
  }
  if (currentModel !== undefined) {
    append(currentModel, false);
  }
  return choices;
};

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

/** Build live `choices` and `caption` overlays for `openrouter.model` and `openrouter.speed` in Settings → AI. */
const openRouterSettingOverlay = (
  currentModel: string | undefined,
  currentSpeed: OpenRouterSpeed,
  catalog: OpenRouterCatalogSnapshot | undefined,
  defaultValue?: unknown
): OpenRouterOverlay => {
  const activeModel = currentModel ?? DEFAULT_OPENROUTER_MODEL;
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
    modelCaption: hostLine,
    modelChoices: modelChoicesOf(currentModel, catalog, defaultValue),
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
  DEFAULT_OPENROUTER_MODEL,
  ensureModelEndpoints,
  isFlashModel,
  openRouterHostsOf,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
  readOpenRouterHosts,
};
