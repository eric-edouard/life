import { z } from "zod";

import { readPaymentDays } from "../../../memory/reads/memory-holdings";
import { payments } from "../../../payments/backend";
import { readModelSpending } from "../../status/spending-read";
import { connectorTool, Day } from "../mcp-tool";

// The connector's money: his payments, only while they are on (`payments()`: off, the connector offers no such tool),
// and Life's model spending (decision 83), his token only: metadata only (amounts, tokens, providers, kinds, the names
// of his agents and matters).

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export const MONEY_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      episode: z.string().optional().describe("An ep_ id"),
      from: Day.describe("Earliest day"),
      to: Day.optional().describe("Last day, included (default: `from`)"),
      who: z.string().optional().describe("A name, alias or handle"),
    }),
    isOffered: () => Boolean(payments()),
    name: "read_payments",
    run: (a) => readPaymentDays(a),
    says: "What {{owner}} paid, from `from` to `to` (bank and wallet, as {{owner}}'s money app counts them): each payment with when, how much, to whom, its category, where {{owner}} was and its episode; then totals per category, per episode and per person {{owner}} was with. Its episode tells what it was for. `who` or `episode` narrows it.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ month: z.string().regex(MONTH).optional() }),
    isHisOnly: true,
    name: "read_model_spending",
    run: ({ month }) => readModelSpending(month),
    says: [
      "What Life costs, for {{owner}}'s app, not questions about {{owner}}'s life (JSON), in one `month` (default {{owner}}'s current one): `meteredUsageCost` dollars and `estimatedListPriceCost` plan tokens at list price, two bases never added; by day, provider, kind and top matters. Fails when a day or the agent service can't be read.",
      [
        'What Life costs, for {{owner}}\'s app, not for questions about {{owner}}\'s life (JSON), in one month (`month` "YYYY-MM", default {{owner}}\'s current one). Two bases, never added: `meteredUsageCost`, dollars a provider charged (OpenRouter, allmodels, historical speech charges; the Mac\'s describer, speech service and Apple\'s model at $0), and `estimatedListPriceCost`, {{owner}}\'s Claude and Codex plans\' tokens at list price, not metered. An amount: `amount`, `currency` "USD", `basis`. `today` ({{owner}}\'s day so far) and `month`:',
        "metered usage; `days`: each day held (the current month: the 1st to today), its `meteredUsageCost`; `byProvider`: `provider`, `meteredUsageCost` or `estimatedListPriceCost`, `tokens`, `hasCompleteCostData` (false: one of its spends came without its amount; known amounts still count as a floor); `byKind` (`night`, `daytime`, `agents` (their models), `web_search` (their web searches), `voice`): `meteredUsageCost` (the agents: `estimatedListPriceCost`, and `meteredUsageCost` for those on pi when any), `tokens`; `unsettled`: Voice work",
        "not settled when its day was written, not counted (the month a floor); `topMatters` (`id`, `matter` its name; each turn stays with the matter recorded when it began, unknown matters count only toward overall totals): at most 5 by tokens, `tokens`, `estimatedListPriceCost`, `meteredUsageCost` (on pi, when any) and `hasCompleteCostData`; `openRouter` (when anything runs on it: `creditLeft`, `memoryAndVoice` with its `monthEnd` at this month's pace, and `agents`, an estimate at list price, not what was charged); `observedAt`. Fails when a day or the agent service can't be read.",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
