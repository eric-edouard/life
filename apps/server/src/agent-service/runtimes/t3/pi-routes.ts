import { join } from "node:path";

import { clock, MIN, SECOND } from "../../../core/clock";
import { memoryPiHome } from "../../../core/pi-login";
import { writePrivate } from "../../../core/secret";
import { settings } from "../../../core/settings";
import {
  openRouterCatalogUntil,
  readOpenRouterRoute,
} from "../../../models/runtime-auth";

type Route = Extract<
  Awaited<ReturnType<typeof readOpenRouterRoute>>,
  { until: number }
>;
const routes = new Map<string, Pick<Route, "provider" | "until">>();

// One agent service owns this file. Pi reads it independently for every request.
function publish(model: string, route?: Route) {
  if (route)
    routes.set(model, { provider: route.provider, until: route.until });
  else routes.delete(model);
  for (const [id, entry] of routes)
    if (entry.until <= clock().getTime()) routes.delete(id);
  writePrivate(
    join(memoryPiHome, "openrouter-routes.json"),
    JSON.stringify(Object.fromEntries(routes))
  );
}

export async function preparePiRoute(model: string, refresh = false) {
  const route = await readOpenRouterRoute(
    model,
    settings().openrouter?.speed ?? "balanced",
    { refresh }
  );
  if (route.pause || !route.hosts.length) {
    if (
      !refresh ||
      route.pause !== "unchecked" ||
      route.catalogUnavailable !== true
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
  if (!slug.startsWith("openrouter/") || !routes.has(model))
    return () => undefined;
  let busy = false;
  let refreshedUntil = 0;
  const tick = async () => {
    const route = routes.get(model);
    if (!route) return;
    const left = route.until - clock().getTime();
    if (
      left <= 0 ||
      (route.provider.zdr !== true &&
        settings().openrouter?.mayKeepCopy?.includes(model) !== true)
    ) {
      publish(model);
      return;
    }
    if (busy) return;
    // A newer catalog may have withdrawn a host's promise: its answer replaces the grant now, not near its end.
    const newest = openRouterCatalogUntil();
    const isSuperseded = newest !== undefined && newest !== route.until;
    if (!isSuperseded && (left > MIN || refreshedUntil === route.until)) return;
    if (!isSuperseded) refreshedUntil = route.until;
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
