import { settings } from "../core/settings";
import type { PaymentsBackend } from "./contract";
import { money } from "./money";

// This install's payments backend, from the `payments` setting: off (the default), Life shows no payment.
// Kept as an explicit boundary (`PaymentsBackend`) even with one backend today so accounting rules (whose money,
// currency conversion, spending classification) stay isolated in the backend while Life only places payments in a day.

/** The backend, or undefined while payments are off. */
export const payments = (): PaymentsBackend | undefined =>
  settings().payments?.backend === "money" ? money : undefined;
