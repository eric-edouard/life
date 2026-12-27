import { z } from "zod";

import { PluginId } from "../core/plugin-id";
import { settings } from "../core/settings";
import { IntegrationTermsSchema } from "../wire/integration";
import type { PaymentsBackend } from "./contract";
import { Payment, PaymentsSync } from "./contract";

// This install's payments backend registry — populated exclusively by owner-installed plugins.
// Kept as an explicit boundary (`PaymentsBackend`) so accounting rules (whose money, currency conversion, spending
// classification) stay isolated in each plugin while Life validates every payment and sync payload at the boundary.

const backends = new Map<string, { backend: PaymentsBackend; name?: string }>();

/** Registers a plugin payments backend under `id`, validating its terms and wrapping its outputs at the boundary. */
export function registerPaymentsBackend(
  id: string,
  backend: PaymentsBackend,
  name?: string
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
  backends.delete(id);
}

/** The active backend, or undefined while payments are off or the configured id is not registered. */
export const payments = (): PaymentsBackend | undefined => {
  const id = settings().payments?.backend;
  return id === undefined ? undefined : backends.get(id)?.backend;
};

/** Display name of the active payments plugin (e.g. "Money"), or undefined when none is active. */
export const paymentsBackendName = (): string | undefined => {
  const id = settings().payments?.backend;
  return id === undefined ? undefined : backends.get(id)?.name;
};
