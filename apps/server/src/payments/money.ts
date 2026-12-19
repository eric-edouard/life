import { z } from "zod";

import { execOk } from "../core/proc";
import type { PaymentsBackend } from "./contract";
import { Payment, PaymentsSync } from "./contract";

// The money backend: his `money` CLI (`money tx --from --to`, JSON), never its database. Only `backend.ts` uses it.
// `money tx` and `money status` never call a bank, so a read is local and quick. Its own watcher (`money watch`, his
// launchd job, outside Life) reads the banks every 6 h; Life only reads when that last worked.

export const money: PaymentsBackend = {
  between: async (from, to, o = {}) => {
    const out = await execOk(["money", "tx", "--from", from, "--to", to], {
      timeout: o.timeoutMs,
    });
    const r = z.array(Payment).safeParse(JSON.parse(out));
    if (!r.success) {
      const [first] = r.error.issues;
      throw new Error(
        `money tx gave another shape (${first?.path.join(".")}: ${first?.message})`
      );
    }
    return r.data;
  },
  // privacy: Life only runs the money CLI's local reads (`money tx`, `money status`); nothing leaves the Mac through
  // Life. Off: the `payments` setting.
  integration: {
    privacy:
      "Life reads your money app's payments and its last bank sync on this computer. Nothing leaves it through Life.",
    requirements: [],
    value: {
      answer: "€84, most of it at lunch near the office.",
      ask: "What did I spend on food this week?",
    },
  },
  readSync: async (o = {}) =>
    PaymentsSync.parse(
      JSON.parse(await execOk(["money", "status"], { timeout: o.timeoutMs }))
    ),
};
