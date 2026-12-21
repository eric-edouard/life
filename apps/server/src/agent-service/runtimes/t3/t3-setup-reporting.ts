import {
  providerDiagnosticOf,
  reportToDeveloper,
} from "../../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../../core/paths";
import type { ProviderRecord, ProviderSetupClient } from "./t3-provider-setup";

// Keep only in-flight attempts. A repeated poll, a stale failure or opening an account page
// must not generate a new report. Never send provider text, flow IDs, update versions or times.
interface Attempt {
  at: number;
  flow?: string;
}
export const setupDrivers = new WeakMap<
  ProviderSetupClient,
  Map<string, string>
>();
const signingIn = new WeakMap<ProviderSetupClient, Map<string, Attempt>>();
const updating = new WeakMap<ProviderSetupClient, Map<string, Attempt>>();

function attemptsFor(store: typeof signingIn, client: ProviderSetupClient) {
  const attempts = store.get(client) ?? new Map<string, Attempt>();
  store.set(client, attempts);
  return attempts;
}

export const signInAttempts = (client: ProviderSetupClient) =>
  attemptsFor(signingIn, client);

export function recordUpdate(
  client: ProviderSetupClient,
  id: string,
  at: number
) {
  attemptsFor(updating, client).set(id, { at });
}

export function observeUpdates(
  client: ProviderSetupClient,
  config: { providers: ProviderRecord[] }
) {
  const pending = updating.get(client);
  if (!pending) return;
  for (const p of config.providers) {
    const attempt = pending.get(p.instanceId);
    const update = p.updateState;
    if (
      !attempt ||
      typeof update?.startedAt !== "string" ||
      !(Date.parse(update.startedAt) >= attempt.at)
    )
      continue;
    if (!["failed", "succeeded", "unchanged"].includes(update.status)) continue;
    pending.delete(p.instanceId);
    if (update.status === "failed") {
      // Privacy: only T3's terminal failure, under Share error reports to PostHog EU.
      reportToDeveloper(
        LIFE_STATE_DIR,
        providerDiagnosticOf(p.driver, "update_failed"),
        attempt.at
      );
    }
  }
}
