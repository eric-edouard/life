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
function publish(model: string, route?: Route) {
  if (route)
    routes.set(model, {
      provider: route.provider,
      until: route.until,
      catalog: cachedOpenRouterCatalog(),
    });
  else routes.delete(model);
  const allowed = new Map<string, Pick<Route, "provider" | "until">>();
  for (const [id, grant] of routes) {
    if (isAllowed(id, grant))
      allowed.set(id, { provider: grant.provider, until: grant.until });
    else routes.delete(id);
  }
  writePrivate(
    join(memoryPiHome, "openrouter-routes.json"),
    JSON.stringify(Object.fromEntries(allowed))
  );
}

export async function preparePiRoute(model: string, refresh = false) {
  const previous = routes.get(model);
  const route = await readOpenRouterRoute(
    model,
    settings().openrouter?.speed ?? "balanced",
    { refresh }
  );
  if (route.pause || !route.hosts.length || !route.isCurrent()) {
    if (
      routes.get(model) === previous &&
      (!refresh ||
        route.pause !== "unchecked" ||
        route.catalogUnavailable !== true)
    )
      publish(model);
    return route.pause ? route : { pause: "unchecked" as const, name: model };
  }
  publish(model, route);
  return undefined;
}

/** Refresh before the evidence expires. An unreadable catalog cannot extend the previous grant. */
export function renewPiRoute(slug: string) {
  const model = slug.slice("openrouter/".length);
  const initial = routes.get(model);
  if (!slug.startsWith("openrouter/") || !initial) return () => undefined;
  let busy = false;
  let refreshed: Grant | undefined;
  // Keep tracking an active turn even while its unsafe grant is absent from disk.
  let tracked = initial;
  let attempted = initial.catalog;
  const tick = async () => {
    const route = routes.get(model);
    if (route && route !== tracked) {
      tracked = route;
      attempted = route.catalog;
    }
    const allowed = route !== undefined && isAllowed(model, route);
    if (route && !allowed) publish(model);
    if (busy) return;
    const newest = cachedOpenRouterCatalog();
    const isSuperseded = newest !== undefined && newest !== attempted;
    if (!isSuperseded) {
      if (
        !allowed ||
        refreshed === route ||
        route.until - clock().getTime() > MIN
      )
        return;
      refreshed = route;
    }
    attempted = newest;
    busy = true;
    try {
      await preparePiRoute(model, !isSuperseded);
    } finally {
      busy = false;
    }
  };
  const check = () => {
    tick().catch(() => {
      clearInterval(timer);
    });
  };
  const timer = setInterval(check, SECOND);
  timer.unref();
  check();
  return () => clearInterval(timer);
}
