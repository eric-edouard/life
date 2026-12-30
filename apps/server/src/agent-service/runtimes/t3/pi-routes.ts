import { join } from "node:path";

import { clock, MIN, SECOND } from "../../../core/clock";
import { memoryPiHome } from "../../../core/pi-login";
import { writePrivate } from "../../../core/secret";
import { settings } from "../../../core/settings";
import {
  cachedOpenRouterCatalog,
  readOpenRouterRoute,
} from "../../../models/runtime-auth";

type Route = Extract<
  Awaited<ReturnType<typeof readOpenRouterRoute>>,
  { until: number }
>;
type Grant = Pick<Route, "provider" | "until"> & {
  catalog: ReturnType<typeof cachedOpenRouterCatalog>;
};
const routes = new Map<string, Grant>();

function isAllowed(model: string, grant: Grant) {
  if (grant.until <= clock().getTime()) return false;
  const catalog = cachedOpenRouterCatalog();
  if (!catalog) return !grant.catalog && grant.provider.zdr === true;
  if (catalog !== grant.catalog && !catalog.models.some((m) => m.id === model))
    return false;
  const hosts = catalog.zdrByModel.get(model);
  if (grant.provider.zdr === true)
    return grant.provider.only.every((host) => hosts?.has(host) === true);
  return !hosts && settings().openrouter?.mayKeepCopy?.includes(model) === true;
}

// Pi reads this file independently on every retry and native summary.
let dirty = false;

// Keep removals on a failed write, but never publish a failed admission later.
function syncRoutes(model?: string, route?: Route) {
  const allowed = new Map<string, Pick<Route, "provider" | "until">>();
  for (const [id, grant] of routes) {
    if (isAllowed(id, grant))
      allowed.set(id, { provider: grant.provider, until: grant.until });
    else routes.delete(id);
  }
  if (model !== undefined && route)
    allowed.set(model, { provider: route.provider, until: route.until });
  dirty = true;
  writePrivate(
    join(memoryPiHome, "openrouter-routes.json"),
    JSON.stringify(Object.fromEntries(allowed))
  );
  dirty = false;
  if (model !== undefined && route)
    routes.set(model, {
      provider: route.provider,
      until: route.until,
      catalog: cachedOpenRouterCatalog(),
    });
}

const resolveRoute = (model: string, refresh = false) =>
  readOpenRouterRoute(model, settings().openrouter?.speed ?? "balanced", {
    refresh,
  });

export async function preparePiRoute(model: string) {
  const previous = routes.get(model);
  const route = await resolveRoute(model);
  if (route.pause || !route.hosts.length || !route.isCurrent()) {
    if (routes.get(model) === previous) {
      routes.delete(model);
      syncRoutes();
    }
    return route.pause ? route : { pause: "unchecked" as const, name: model };
  }
  syncRoutes(model, route);
  return undefined;
}

const renewals = new Map<string, () => () => void>();

/** One refresh per model, for as long as an authorized turn still needs it. */
export function renewPiRoute(slug: string): () => void {
  const model = slug.slice("openrouter/".length);
  if (!slug.startsWith("openrouter/")) return () => undefined;
  const subscribe = renewals.get(model);
  if (subscribe) return subscribe();
  const initial = routes.get(model);
  if (!initial) return () => undefined;
  let users = 0;
  let busy = false;
  let revoked = false;
  let tracked = initial;
  let attempted = initial.catalog;
  let retryAt = 0;
  const active = () => renewals.get(model) === joinTurn;
  const stop = () => {
    clearInterval(timer);
    if (active()) renewals.delete(model);
  };
  function joinTurn() {
    // A fresh admission can succeed before a failed revocation write retries.
    if (revoked && routes.has(model)) {
      stop();
      return renewPiRoute(slug);
    }
    users++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users === 0 && active()) {
        stop();
        if (dirty) {
          try {
            syncRoutes();
          } catch {
            // Pi also enforces expiry independently if the disk is unavailable.
          }
        }
      }
    };
  }
  const withdrawn = () =>
    tracked.provider.zdr !== true &&
    settings().openrouter?.mayKeepCopy?.includes(model) !== true;
  const apply = (
    result: Awaited<ReturnType<typeof resolveRoute>>,
    previous: Grant | undefined,
    superseded: boolean
  ) => {
    if (!active() || revoked || routes.get(model) !== previous) return;
    if (
      withdrawn() ||
      result.pause === "retention" ||
      (result.pause === "unchecked" && result.catalogUnavailable === false)
    ) {
      revoked = true;
      routes.delete(model);
      syncRoutes();
      return stop();
    }
    if (result.pause === "unchecked" && result.catalogUnavailable === true)
      return;
    // A renewal always requires fresh evidence, even for the offline default.
    const current = cachedOpenRouterCatalog();
    if (
      result.pause ||
      !current ||
      !result.isCurrent() ||
      !result.hosts.length
    ) {
      if (!superseded || (!result.pause && result.isCurrent()))
        attempted = current;
      routes.delete(model);
      syncRoutes();
      return;
    }
    syncRoutes(model, result);
  };
  const tick = async () => {
    if (!active()) return;
    const route = routes.get(model);
    if (route && route !== tracked) {
      tracked = route;
      attempted = route.catalog;
      retryAt = 0;
    }
    revoked ||= withdrawn();
    if (dirty || (route && !isAllowed(model, route))) syncRoutes();
    if (revoked) return stop();
    if (busy) return;
    const now = clock().getTime();
    const newest = cachedOpenRouterCatalog();
    const superseded = newest !== undefined && newest !== attempted;
    if (!superseded && (retryAt ? now < retryAt : tracked.until - now > MIN))
      return;

    attempted = newest;
    const previous = routes.get(model);
    busy = true;
    retryAt = now + 15 * SECOND;
    try {
      const result = await resolveRoute(model, !superseded);
      apply(result, previous, superseded);
    } finally {
      busy = false;
    }
  };
  const check = () => {
    tick().catch(() => {
      // A file error retries locally on the next tick. Back off failed lookups.
      if (!dirty) retryAt = clock().getTime() + 15 * SECOND;
    });
  };
  const timer = setInterval(check, SECOND);
  timer.unref();
  renewals.set(model, joinTurn);
  const release = joinTurn();
  check();
  return release;
}
