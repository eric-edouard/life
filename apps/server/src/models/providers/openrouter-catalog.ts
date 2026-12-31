// Live OpenRouter catalog discovery, retention marks and host selection: public GETs to openrouter.ai (no API key, no user data),
// cached in memory for 1 hour via `clock()`. Never throws or blocks offline: Flash falls back to vetted static hosts.
import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { FLASH_MODEL } from "../../core/model-selection";
import { readOpenRouterKey } from "../../core/secret";
import { settings } from "../../core/settings";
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
  hasTools?: boolean;
  contextLength: number;
  maxOutputTokens?: number;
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
  /** The name OpenRouter's reply gives this host, which can differ from its tag (`google-vertex`: "Google"). */
  servedAs?: string;
  tag: string;
}

interface OpenRouterCatalogSnapshot {
  endpointsByModel: Map<string, OpenRouterEndpointEntry[]>;
  fetchedAt: number;
  models: OpenRouterModelEntry[];
  flagged: Set<string>;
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
  data: z.array(RawRecordSchema),
});
const EndpointsPayload = z.object({
  data: z.object({ endpoints: z.array(RawRecordSchema).optional() }).optional(),
});
const StringArraySchema = z.array(z.string());

let loading: Promise<OpenRouterCatalogSnapshot> | undefined;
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
    redirect: "error",
    signal: AbortSignal.timeout(LIMITS.fetchTimeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${String(res.ok)}`);
  }
  return await res.json();
};

const parseModelEntry = (row: RawRecord): OpenRouterModelEntry | undefined => {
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
    // OpenRouter lists hosts that may keep prompts for abuse checks here too: only an explicit no passes.
    row.safety_retention === false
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
  if (age < 0 || age >= LIMITS.catalogTtlMs) {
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
  const rows = DataArrayPayload.parse(zdrRaw).data;
  const zdrByModel = parseZdrByModel(rows);
  const flagged = new Set<string>();
  const uncertain = new Set<string>();
  for (const row of rows) {
    const id = stringOf(row.model_id);
    if (id === undefined || id === "") continue;
    if (row.safety_retention === true) flagged.add(id);
    else if (row.safety_retention !== false) uncertain.add(id);
  }
  for (const id of uncertain) flagged.delete(id);
  return {
    flagged,
    endpointsByModel: new Map(),
    fetchedAt: clock().getTime(),
    models: DataArrayPayload.parse(modelsRaw)
      .data.map(parseModelEntry)
      .filter((m) => m !== undefined),
    zdrByModel,
  };
};

/** Fetch (or return cached) OpenRouter models + ZDR map; returns undefined offline, never throws. */
const readOpenRouterCatalog = async (
  fetcher: FetchLike = fetch,
  refresh = false
): Promise<OpenRouterCatalogSnapshot | undefined> => {
  const fresh = cachedOpenRouterCatalog();
  if (fresh && !refresh) {
    return fresh;
  }
  try {
    loading ??= fetchCatalogSnapshot(fetcher).finally(() => {
      loading = undefined;
    });
    cachedCatalog = await loading;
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
  const parsed = await fetchModelEndpoints(
    concrete,
    zdrTags ?? new Set(),
    fetcher
  );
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
 * Synchronously resolve permitted hosts from the cached catalog if warm; offline/cold falls back to static vetted hosts
 * ONLY for Flash models (never sends incompatible Flash hosts for a non-Flash model like Pro).
 */
const openRouterHostsOf = (
  model: string,
  speed: OpenRouterSpeed,
  isFastPreferred = false,
  catalog: OpenRouterCatalogSnapshot | undefined = cachedOpenRouterCatalog(),
  accepted = false,
  pin?: string
): ResolvedOpenRouterHosts | undefined => {
  if (catalog) {
    if (!catalog.models.some((entry) => entry.id === model)) return undefined;
    const concrete = model;
    const keepsNothing = catalog.zdrByModel.has(model);
    const endpoints = catalog.endpointsByModel
      .get(concrete)
      ?.filter(
        (ep) =>
          (keepsNothing ? ep.isZdr : accepted) &&
          (pin === undefined || ep.tag === pin)
      );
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
    if (endpoints || model !== FLASH_MODEL || !keepsNothing) return undefined;
  }
  if (model !== FLASH_MODEL) return undefined;
  const hosts = [
    ...(isFastPreferred || speed === "fastest"
      ? STATIC_FLASH_FAST_HOSTS
      : STATIC_FLASH_CHEAP_HOSTS),
  ].filter(
    (h) =>
      (pin === undefined || h === pin) &&
      (!catalog || catalog.zdrByModel.get(model)?.has(h) === true)
  );
  return hosts.length > 0
    ? { concreteModel: model, hosts, isStaticFallback: true }
    : undefined;
};

export function retentionOf(
  catalog: OpenRouterCatalogSnapshot | undefined,
  model: string
): "nothing" | "flagged" | "noPromise" | "unknown" {
  if (catalog?.models.some((m) => m.id === model) !== true) return "unknown";
  if (catalog.zdrByModel.has(model)) return "nothing";
  return catalog.flagged.has(model) ? "flagged" : "noPromise";
}

export function openRouterMemoryStatus() {
  const catalog = cachedOpenRouterCatalog();
  const model = settings().openrouter?.model ?? FLASH_MODEL;
  const name = cleanModelNameOf(
    catalog?.models.find((m) => m.id === model)?.name ??
      (model === FLASH_MODEL ? "DeepSeek V4.1 Flash" : model)
  );
  // Not looked up yet is no failed check: only the name.
  return catalog
    ? retentionLabel({ name, retention: retentionOf(catalog, model) })
    : name;
}

export const retentionLabel = ({
  name,
  retention,
}: Pick<OpenRouterCatalogModel, "name" | "retention">) =>
  `${name} · ${retention === "nothing" ? "Not normally stored" : retention === "unknown" ? "Couldn't check" : "May keep a copy"}`;

export const providerOfHosts = (hosts: string[], keepsNothing = true) => ({
  allow_fallbacks: false,
  data_collection: "deny" as const,
  only: hosts,
  order: hosts,
  ...(keepsNothing ? { zdr: true } : {}),
});

export async function readOpenRouterRoute(
  model: string,
  speed: OpenRouterSpeed,
  options: { pin?: string; refresh?: boolean; fetcher?: FetchLike } = {}
) {
  const catalog = await readOpenRouterCatalog(options.fetcher, options.refresh);
  const retention = retentionOf(catalog, model);
  const fallback =
    !catalog && model === FLASH_MODEL && options.refresh !== true;
  const name = cleanModelNameOf(
    catalog?.models.find((m) => m.id === model)?.name ?? model
  );
  if (retention === "unknown" && !fallback)
    return {
      pause: "unchecked",
      name,
      catalogUnavailable: catalog === undefined,
    } as const;
  const accepted = settings().openrouter?.mayKeepCopy?.includes(model) === true;
  if (retention !== "nothing" && !fallback && !accepted)
    return { pause: "retention", name } as const;
  if (
    catalog &&
    !(await ensureModelEndpoints(model, catalog, options.fetcher)) &&
    !openRouterHostsOf(model, speed, false, catalog)
  )
    return { pause: "unchecked", name } as const;
  if (
    accepted &&
    retention !== "nothing" &&
    !fallback &&
    settings().openrouter?.mayKeepCopy?.includes(model) !== true
  )
    return { pause: "retention", name } as const;
  const until = (catalog?.fetchedAt ?? clock().getTime()) + LIMITS.catalogTtlMs;
  if (catalog && catalog !== cachedOpenRouterCatalog())
    return { pause: "unchecked", name } as const;
  if (until <= clock().getTime()) return { pause: "unchecked", name } as const;
  const hosts =
    openRouterHostsOf(model, speed, false, catalog, accepted, options.pin)
      ?.hosts ?? [];
  return {
    hosts,
    ...(retention === "nothing" &&
      options.pin === undefined &&
      !hosts.length && { isWaitingForHost: true }),
    // A parallel lookup can outlive this snapshot or the owner's consent.
    isCurrent: () =>
      clock().getTime() < until &&
      catalog === cachedOpenRouterCatalog() &&
      (fallback ||
        retention === "nothing" ||
        settings().openrouter?.mayKeepCopy?.includes(model) === true),
    provider: providerOfHosts(hosts, fallback || retention === "nothing"),
    until,
  };
}

export const MAX_TOKENS = 131_072;

/** Every permitted retry must fit. Cold choices fit the smallest eligible host. Flash retains the measured baseline. */
export function openRouterLimits(
  model: string,
  inputTokens = 0,
  host?: string
) {
  const catalog = cachedOpenRouterCatalog();
  const row = catalog?.models.find((m) => m.id === model);
  const endpoints =
    catalog?.endpointsByModel
      .get(model)
      ?.filter(
        (e) =>
          (host === undefined || e.tag === host) &&
          (!catalog.zdrByModel.has(model) || e.isZdr)
      ) ?? [];
  if (model === FLASH_MODEL) return { context: 1_048_576, output: MAX_TOKENS };
  if (!endpoints.length)
    return { context: LIMITS.minContextTokens, output: LIMITS.minOutputTokens };
  const context = Math.min(
    row?.contextLength ?? LIMITS.minContextTokens,
    ...endpoints.map((e) => e.contextLength)
  );
  const output = Math.min(
    // A cold batch may already fill all but the minimum reply on a newly discovered host.
    Math.max(1, context - inputTokens),
    MAX_TOKENS,
    row?.maxOutputTokens ?? MAX_TOKENS,
    ...endpoints.map((e) => e.maxOutputTokens ?? LIMITS.minOutputTokens)
  );
  return { context, output };
}

/** Exact chat model for a private worker. Its offline catalog may predate the selected revision. */
export async function readIsolatedModel(model: string, pin?: string) {
  if (
    model.length > 256 ||
    !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu.test(model)
  )
    return undefined;
  const route = await readOpenRouterRoute(
    model,
    settings().openrouter?.speed ?? "balanced",
    { pin }
  );
  if ("pause" in route) return undefined;
  const [host] = route.hosts;
  const row = cachedOpenRouterCatalog()?.models.find((m) => m.id === model);
  if (
    host === undefined ||
    host.length === 0 ||
    row?.hasTools !== true ||
    (pin !== undefined && (pin !== host || route.hosts.length !== 1))
  )
    return undefined;
  const isCurrent = () => route.isCurrent() && Boolean(readOpenRouterKey());
  if (!isCurrent()) return undefined;
  const { context, output } = openRouterLimits(model, 0, host);
  const contextWindow = Math.min(context, row.contextLength);
  const maxTokens = Math.min(
    output,
    contextWindow,
    row.maxOutputTokens ?? output
  );
  if (
    !Number.isSafeInteger(contextWindow) ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1
  )
    return undefined;
  const metadata = {
    contextWindow,
    maxTokens,
    input: row.inputPerM,
    output: row.outputPerM,
  };
  return { host, isCurrent, metadata, provider: route.provider };
}

/** The name a reply from `host` carries, by the catalog. */
export const servedNameOf = (model: string, host: string) =>
  cachedOpenRouterCatalog()
    ?.endpointsByModel.get(model)
    ?.find((e) => e.tag === host)?.servedAs;

export const pausedModelLine = (name: string) =>
  `${name} may now keep a copy. Life stopped using it.`;
export const isModelPaused = (error: unknown) =>
  error instanceof Error && error.name === "model_paused";

/** Never let a provider pause consume a content retry or advance a cursor. */
export function rethrowModelPause(error: unknown) {
  if (isModelPaused(error)) throw error;
}

export async function isMemoryModelPaused(engine: string) {
  if (engine !== "openrouter") return false;
  const cfg = settings().openrouter;
  const route = await readOpenRouterRoute(
    cfg?.model ?? FLASH_MODEL,
    cfg?.speed ?? "balanced"
  );
  return !!route.pause || route.isWaitingForHost === true;
}

const fmtUsd = (amount: number): string =>
  amount < LIMITS.subDimeUsd
    ? `$${amount.toFixed(LIMITS.subDimeDecimals)}`
    : `$${amount.toFixed(LIMITS.standardUsdDecimals)}`;

const hostLineOf = (resolved: ResolvedOpenRouterHosts | undefined): string => {
  if (!resolved) {
    return "Life checks available hosts when online";
  }
  const hosts = resolved.hosts.slice(0, LIMITS.captionHostLimit).join(", ");
  if (resolved.inputPerM === undefined || resolved.outputPerM === undefined) {
    return hosts;
  }
  return `${hosts} · ${fmtUsd(resolved.inputPerM)} in / ${fmtUsd(resolved.outputPerM)} out per 1M`;
};

/** Live host caption for the active OpenRouter model. */
const openRouterSettingOverlay = (
  currentSpeed: OpenRouterSpeed,
  catalog: OpenRouterCatalogSnapshot | undefined,
  activeModel: string = FLASH_MODEL
) => {
  const resolved = openRouterHostsOf(
    activeModel,
    currentSpeed,
    false,
    catalog,
    true
  );
  const fastResolved = openRouterHostsOf(
    activeModel,
    currentSpeed,
    true,
    catalog,
    true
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

/** Intelligence tier surfaced in the model picker (Opus 5.6 spec). */
type OpenRouterModelTier = "tested" | "strong" | "good" | "light" | "unrated";

interface OpenRouterCatalogModel {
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

const cleanModelNameOf = (name: string): string => {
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

const openRouterCatalogList = (
  catalog: OpenRouterCatalogSnapshot | undefined,
  active = FLASH_MODEL,
  accepted: readonly string[] = [],
  speed: OpenRouterSpeed = "balanced"
): OpenRouterCatalogModel[] => {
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
        openRouterHostsOf(m.id, speed, false, catalog, isAccepted)?.hosts ?? [];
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
};

export type {
  OpenRouterCatalogModel,
  OpenRouterCatalogSnapshot,
  OpenRouterEndpointEntry,
  OpenRouterModelEntry,
  OpenRouterModelTier,
  ResolvedOpenRouterHosts,
};
export {
  cachedOpenRouterCatalog,
  ensureModelEndpoints,
  openRouterCatalogList,
  openRouterHostsOf,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
};
