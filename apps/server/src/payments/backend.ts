import { z } from "zod";

import { settings } from "../core/settings";
import { PluginId } from "../core/settings-schema";
import { IntegrationTermsSchema } from "../wire/integration";
import type { PaymentsBackend } from "./contract";
import { Payment, PaymentsSync } from "./contract";
import { money } from "./money";

// This install's payments backend registry, pre-seeded with built-in `"money"`.
// Kept as an explicit boundary (`PaymentsBackend`) so accounting rules (whose money, currency conversion, spending
// classification) stay isolated in each backend while Life validates every payment and sync payload at the boundary.

const BUILT_IN_MONEY = "money";
const backends = new Map<string, PaymentsBackend>([[BUILT_IN_MONEY, money]]);

/** Registers a plugin payments backend under `id`, validating its terms and wrapping its outputs at the boundary. */
export function registerPaymentsBackend(
  id: string,
  backend: PaymentsBackend
): void {
  const validId = PluginId.parse(id);
  if (backends.has(validId)) {
    throw new Error(`payments backend already registered: ${validId}`);
  }
  if (
    typeof backend.between !== "function" ||
    typeof backend.readSync !== "function"
  ) {
    throw new TypeError(
      `payments backend "${validId}" must provide between() and readSync()`
    );
  }
  const integration = IntegrationTermsSchema.parse(backend.integration);
  backends.set(validId, {
    between: async (from, to, o) =>
      z.array(Payment).parse(await backend.between(from, to, o)),
    integration,
    readSync: async (o) => PaymentsSync.parse(await backend.readSync(o)),
  });
}

/** Unregisters a plugin payments backend (refuses built-in `"money"`). Returns whether an entry was removed. */
export function unregisterPaymentsBackend(id: string): boolean {
  if (id === BUILT_IN_MONEY) {
    return false;
  }
  return backends.delete(id);
}

/** Registered payments backend ids. */
export const paymentsBackendIds = (): readonly string[] => [...backends.keys()];

/** The active backend, or undefined while payments are off or the configured id is not registered. */
export const payments = (): PaymentsBackend | undefined => {
  const id = settings().payments?.backend;
  return id === undefined ? undefined : backends.get(id);
};
