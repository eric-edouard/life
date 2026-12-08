import { z } from "zod";
import { paymentsOf } from "../../../memory/payments-read";
import { payments } from "../../../payments/backend";
import { readSpending } from "../../spending-read";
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
    run: (a) => paymentsOf(a),
    says: "His payments (bank and wallet, as his money app counts them) from `from` to `to`, each placed in his day: when, how much, to whom, its category, where he was and the episode it happened in (a bank that gives only the day: no time, place or episode). Then what was paid per category, what each episode cost him, and, per person, the whole of what was paid in the episodes they were in. `who` or `episode` narrows it. To know what an unrecognised payment was, read where he was and the episode.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ month: z.string().regex(MONTH).optional() }),
    isHisOnly: true,
    name: "read_spending",
    run: ({ month }) => readSpending(month),
    says: [
      'His token only. What Life costs, for his app, not questions about his life (JSON), in one `month` (default his current one): `billed` dollars and `equivalent` plan tokens at list price, two bases never added; by day, provider, kind and top matters. Fails when a day or the desk can\'t be read. Fields: `fetch("ask/read_spending")`.',
      [
        'His token only. What Life costs, for his app, not for questions about his life (JSON), in one month (`month` "YYYY-MM", default his current one). Two bases, never added: `billed`, dollars a provider charged (OpenRouter, allmodels, ElevenLabs; the Mac\'s describer, speech service and Apple\'s model at $0), and `equivalent`, his Claude and Codex plans\' tokens at list price, not billed. An amount: `amount`, `currency` "USD", `basis`. `today` (his day so far) and `month`:',
        "billed; `days`: each day held (the current month: the 1st to today), its `billed`; `byProvider`: `provider`, `billed` or `equivalent`, `tokens`, `reported` (false: one of its spends came without its amount; what was reported still counts); `byKind` (`night`, `daytime`, `agents` (their models), `web_search` (their web searches), `apify` (their Apify runs), `voice`): `billed` (the agents: `equivalent`, and `billed` for those on pi when any), `tokens`; `unsettled`: Voice work",
        "not settled when its day was written, not counted (the month a floor); `topMatters` (`id`, `matter` its name; a turn's matter by its assignment's anchors): at most 5 by tokens, `tokens`, `equivalent`, `billed` (on pi, when any) and `reported`; `observedAt`. Fails when a day or the desk can't be read.",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];
