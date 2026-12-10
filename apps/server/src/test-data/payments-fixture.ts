import "./only-in-tests";
import type { PaymentsBackend } from "../payments/contract";

// Tests only: a payments backend's parts beside `between` (a test spreads it and gives its own): inert terms, no sync
// yet.

export const PAYMENTS_FIXTURE: Omit<PaymentsBackend, "between"> = {
  integration: {
    privacy: "A test backend: nothing leaves.",
    requirements: [],
    value: { answer: "€12 at the bakery.", ask: "What did I pay today?" },
  },
  readSync: () => Promise.resolve({ error: null, okAt: null }),
};
