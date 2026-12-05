import { z } from "zod";
import { execOk } from "../core/proc";
import { Payment, type PaymentsBackend, PaymentsSync } from "./contract";

// The money backend: his `money` CLI (`money tx --from --to`, JSON), never its database. Only `backend.ts` uses it.
// `money tx` never calls a bank, so a read is local and quick; `money watch` is what reads the banks, every 6 h.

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
  }, // privacy: its watcher (`money watch`) reads his bank account through Enable Banking and his bank's mails through
  // gog (Gmail), sends payee names and amounts to Claude (his Claude Code) for categories, and asks frankfurter.app
  // for the day's rate; his phone's payment notifications reach it through his own Cloudflare tunnel. Off: the
  // `payments` setting.
  integration: {
    privacy:
      "The money app reads your banks through Enable Banking and your bank's mails in Gmail, sends payee names and amounts to Claude to sort them, gets the day's exchange rate from frankfurter.app, and takes your phone's payment alerts through your own Cloudflare tunnel.",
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
  watcher: ["money", "watch"],
};
