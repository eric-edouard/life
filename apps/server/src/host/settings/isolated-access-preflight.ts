import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { selectionOf } from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { isAgentServiceEnabled } from "../../core/outputs";
import { notDone } from "../../core/refused";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import * as runtimeAuth from "../../models/runtime-auth";
import {
  checkIsolatedRuntimeAssets,
  type IsolatedAssetsCheckOptions,
  type IsolatedAssetsCheckResult,
} from "../platform/isolated-runtime-assets";

export {
  checkIsolatedRuntimeAssets,
  type IsolatedAssetsCheckOptions,
  type IsolatedAssetsCheckResult,
};

export interface IsolatedModelRoute {
  isCurrent: () => boolean;
}

export interface IsolatedPreflightSnapshot {
  readonly routes: readonly IsolatedModelRoute[];
  readonly snapshot: Settings;
}

/** Testable boundary for `models/runtime-auth`'s `readIsolatedModel` and runtime asset checks. */
export const isolatedPreflightDeps = {
  checkAssets: (): Promise<IsolatedAssetsCheckResult> =>
    checkIsolatedRuntimeAssets(),
  readIsolatedModel: (model: string): Promise<IsolatedModelRoute | undefined> =>
    runtimeAuth.readIsolatedModel(model),
};

/**
 * Preflights enabling Isolated mode: requires Run agents on, Life's OpenRouter key, packaged isolated runtime assets,
 * a fresh (< 1 min) T3 agent catalog, signed-in Pi instance + exact OpenRouter model for both default agents and Ask
 * Life, and live route verification through `models/runtime-auth`'s `readIsolatedModel`.
 */
export async function preflightIsolatedAccess(
  current: Settings
): Promise<IsolatedPreflightSnapshot> {
  if (!isAgentServiceEnabled(current)) {
    throw notDone("Turn on Run agents in Settings before choosing Isolated.");
  }
  if (readOpenRouterKey() === undefined) {
    throw notDone(
      "Connect OpenRouter on your computer before choosing Isolated."
    );
  }
  const assets = await isolatedPreflightDeps.checkAssets();
  if (!assets.ok) {
    throw notDone(
      `Isolated runtime assets are not ready on this computer (missing ${assets.missing}). Update or reinstall Life and try again.`
    );
  }
  const choices = readAgentChoices();
  const age =
    choices === undefined
      ? Number.NaN
      : clock().getTime() - Date.parse(choices.at);
  if (choices === undefined || !(age >= 0 && age < MIN)) {
    throw notDone(
      "Agent model choices are not up to date yet. Wait a moment and try again, or open AI models to pick an available OpenRouter model."
    );
  }

  const targets = [
    { label: "agents", sel: selectionOf({}) },
    { label: "Ask Life", sel: selectionOf({ role: "main" }) },
  ] as const;

  const bareModels = new Set<string>();
  for (const { label, sel } of targets) {
    const subject = label === "agents" ? "Agents" : "Ask Life";
    if (!sel) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    const instance = choices.instances.find(
      (i) => i.instanceId === sel.instanceId
    );
    if (instance?.driver !== "pi") {
      throw notDone(
        `${subject} must use a signed-in OpenRouter account in AI models before choosing Isolated.`
      );
    }
    if (
      typeof sel.model !== "string" ||
      !sel.model.startsWith("openrouter/") ||
      !instance.models.some((m) => m.id === sel.model)
    ) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    const bareId = sel.model.slice("openrouter/".length);
    if (bareId.length === 0) {
      throw notDone(
        `Choose an available OpenRouter model for ${label} in AI models before choosing Isolated.`
      );
    }
    bareModels.add(bareId);
  }

  const routes: IsolatedModelRoute[] = [];
  for (const bareId of bareModels) {
    const route = await isolatedPreflightDeps.readIsolatedModel(bareId);
    if (route?.isCurrent() !== true) {
      throw notDone(
        "Your selected OpenRouter model is not supported for Isolated mode right now. Open AI models to pick an available OpenRouter model, or try again."
      );
    }
    routes.push(route);
  }

  return { routes, snapshot: current };
}

/** Synchronous recheck under `setSettings`'s writer lock: refuses stale settings, credentials, or routes. */
export function assertIsolatedPreflightCurrent(
  preflight: IsolatedPreflightSnapshot,
  now: Settings
): void {
  if (!Bun.deepEquals(now, preflight.snapshot, true)) {
    throw notDone("Settings changed while checking Isolated mode. Try again.");
  }
  if (readOpenRouterKey() === undefined) {
    throw notDone(
      "OpenRouter credentials changed while checking Isolated mode. Reconnect OpenRouter and try again."
    );
  }
  if (preflight.routes.some((route) => !route.isCurrent())) {
    throw notDone(
      "Your OpenRouter model route changed while checking Isolated mode. Open AI models and try again."
    );
  }
}
