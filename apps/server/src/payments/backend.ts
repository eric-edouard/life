import { z } from "zod";

import { forgetCached } from "../core/cached";
import { PluginId } from "../core/plugin-id";
import { IntegrationTermsSchema } from "../wire/integration";
import type { PaymentsBackend } from "./contract";
import { Payment, PaymentsSync } from "./contract";

// This install's payments backend registry — populated exclusively by owner-installed plugins.
// Kept as an explicit boundary (`PaymentsBackend`) so accounting rules (whose money, currency conversion, spending
// classification) stay isolated in each plugin while Life validates every payment and sync payload at the boundary.

const backends = new Map<
  string,
  { backend: PaymentsBackend; name?: string; available?: () => boolean }
>();

/** Registers a plugin payments backend under `id`, validating its terms and wrapping its outputs at the boundary. */
export function registerPaymentsBackend(
  id: string,
  backend: PaymentsBackend,
  name?: string,
  available?: () => boolean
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
  forgetCached("payments sync");
  backends.set(validId, {
    available,
    backend: {
      between: async (from, to, o) =>
        z.array(Payment).parse(await backend.between(from, to, o)),
      integration,
      readSync: async (o) => PaymentsSync.parse(await backend.readSync(o)),
    },
    ...(name !== undefined && name.trim() !== "" ? { name: name.trim() } : {}),
  });
}

/** Removes a registered payments backend (for tests and plugin teardown). */
export function unregisterPaymentsBackend(id: string): void {
  if (backends.delete(id)) forgetCached("payments sync");
}

const providers = () =>
  [...backends.values()].filter((item) => item.available?.() ?? true);
const soleProvider = () => {
  const current = providers();
  return current.length === 1 ? current[0] : undefined;
};
export const payments = (): PaymentsBackend | undefined =>
  soleProvider()?.backend;
export const paymentsBackendName = (): string | undefined =>
  soleProvider()?.name;
export const hasPaymentsConflict = () => providers().length > 1;
