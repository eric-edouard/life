// Live OpenRouter catalog discovery, retention marks and host selection: public GETs to openrouter.ai (no API key, no user data),
// cached in memory for 1 hour via `clock()`. Never throws or blocks offline: Flash falls back to vetted static hosts.
import { clock } from "../../core/clock";
import { FLASH_MODEL } from "../../core/model-selection";
import { readOpenRouterKey } from "../../core/secret";
import { settings } from "../../core/settings";
import type { OpenRouterSpeed } from "../../core/settings";
import {
  DataArrayPayload,
  EndpointsPayload,
  type FetchLike,
  LIMITS,
  type OpenRouterCatalogSnapshot,
  type OpenRouterEndpointEntry,
  parseEndpoints,
  parseModelEntry,
  parseZdrByModel,
  type ResolvedOpenRouterHosts,
  selectHostsFromEndpoints,
  STATIC_FLASH_CHEAP_HOSTS,
  STATIC_FLASH_FAST_HOSTS,
  stringOf,
} from "./openrouter-catalog-parse";
import {
  buildOpenRouterCatalogList,
  cleanModelNameOf,
  hostLineOf,
  type OpenRouterCatalogModel,
  retentionLabel,
  retentionOf,
} from "./openrouter-catalog-tiers";

export { FLASH_MODEL as DEFAULT_OPENROUTER_MODEL } from "../../core/model-selection";

let loading: Promise<OpenRouterCatalogSnapshot> | undefined;
let cachedCatalog: OpenRouterCatalogSnapshot | undefined;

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

const openRouterCatalogList = (
  catalog: OpenRouterCatalogSnapshot | undefined,
  active = FLASH_MODEL,
  accepted: readonly string[] = [],
  speed: OpenRouterSpeed = "balanced"
): OpenRouterCatalogModel[] =>
  buildOpenRouterCatalogList(
    catalog,
    active,
    accepted,
    speed,
    openRouterHostsOf
  );

export { retentionLabel } from "./openrouter-catalog-tiers";
export type { OpenRouterCatalogSnapshot } from "./openrouter-catalog-parse";
export type { OpenRouterCatalogModel } from "./openrouter-catalog-tiers";
export {
  cachedOpenRouterCatalog,
  ensureModelEndpoints,
  openRouterCatalogList,
  openRouterHostsOf,
  openRouterSettingOverlay,
  readOpenRouterCatalog,
};
