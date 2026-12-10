// `bun scripts/bench/bench-decisions.ts [--days n] [--per-day n]`: times `agentQuestionsNow` over synthetic typed cards (chats-tab
// spec §5.1, PR B gate 0c): `--days` days (10 years) of `--per-day` typed sends, each with its lines (asked and its silent
// delivery, answered, send-started, sent; one in five a remainder card asked and withdrawn), about 5 lines a send. Writes only into a
// fresh temporary data folder it makes (`LIFE_OWNER_DATA_DIR`), never his data; prints the timings; exits 1 past 100 ms.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DAY } from "@life/server/src/core/clock";
import { withScratchDir } from "../shared/script-cli";

const { values } = parseArgs({
  options: {
    days: { default: "3650", type: "string" },
    "per-day": { default: "100", type: "string" },
  },
});
const exitCode = await withScratchDir("life-bench-decisions-", async (dir) => {
  process.env.LIFE_OWNER_DATA_DIR = dir;
  mkdirSync(join(dir, "memory"), { recursive: true });

  const START = Date.parse("2026-12-09T00:00:00Z") - Number(values.days) * DAY;
  const lines: string[] = [];
  const v = { schemaVersion: 3 };
  let made = 0;
  /** The next card's id. */
  const nextId = () => {
    made += 1;
    return `dec_${made.toString(16).padStart(12, "0")}`;
  };
  for (let day = 0; day < Number(values.days); day += 1) {
    for (let i = 0; i < Number(values["per-day"]); i += 1) {
      const t = START + day * DAY + i * 600_000;
      const iso = (ms: number) => new Date(t + ms).toISOString();
      const card = (cardId: string) => ({
        ...v,
        asker: "owner",
        at: iso(0),
        context: "",
        deadline: iso(3_600_000),
        draft: {
          channel: "whatsapp",
          chat: `6612345${String(i % 40).padStart(4, "0")}@s.whatsapp.net`,
          text: "On my way, see you in ten minutes",
          to: "Mai",
        },
        id: cardId,
        kind: "asked",
        links: [],
        onSilence: "drop",
        options: [
          { id: "send", label: "Send", outgoing: true },
          { icon: "drop", id: "drop", label: "Don't send" },
        ],
        origin: "typed",
        question: "Send this to Mai?",
        recommended: "send",
        title: "To Mai",
      });
      const id = nextId();
      lines.push(
        JSON.stringify(card(id)),
        JSON.stringify({
          ...v,
          at: iso(0),
          id,
          kind: "delivered",
          silent: true,
          verdict: "deliver",
        }),
        JSON.stringify({
          ...v,
          at: iso(2000),
          id,
          kind: "answered",
          options: ["send"],
          via: "connector",
        }),
        JSON.stringify({ ...v, at: iso(2100), id, kind: "send-started" }),
        JSON.stringify({
          ...v,
          at: iso(4000),
          eventId: `$ev${made}`,
          id,
          kind: "sent",
        })
      );
      if (i % 5 === 0) {
        const rest = nextId();
        lines.push(
          JSON.stringify(card(rest)),
          JSON.stringify({
            ...v,
            at: iso(0),
            id: rest,
            kind: "delivered",
            silent: true,
            verdict: "deliver",
          }),
          JSON.stringify({
            ...v,
            at: iso(60_000),
            id: rest,
            kind: "withdrawn",
            why: "he sent a newer draft into its chat instead",
          })
        );
      }
    }
  }
  writeFileSync(
    join(dir, "memory", "decisions.jsonl"),
    `${lines.join("\n")}\n`
  );

  const { agentQuestionsNow } = await import(
    "@life/server/src/memory/decisions/agent-questions"
  );
  const now = new Date("2026-12-09T00:00:00Z");
  /** The median of 10 warm reads, after a cold one. */
  function timed(isWithTyped: boolean) {
    let t = performance.now();
    const all = agentQuestionsNow(now, { withTyped: isWithTyped });
    const cold = performance.now() - t;
    const warm: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      t = performance.now();
      agentQuestionsNow(now, { withTyped: isWithTyped });
      warm.push(performance.now() - t);
    }
    warm.sort((a, b) => a - b);
    return {
      cards: all.length,
      cold: Math.round(cold),
      warmMedian: Math.round(warm[5] ?? 0),
    };
  }
  const byDefault = timed(false);
  const typedToo = timed(true);
  console.log(
    JSON.stringify({ byDefault, lines: lines.length, withTyped: typedToo })
  );
  return Math.max(byDefault.warmMedian, typedToo.warmMedian) > 100 ? 1 : 0;
});
process.exit(exitCode);
