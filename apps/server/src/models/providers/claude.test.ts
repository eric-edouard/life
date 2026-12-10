import { expect, test } from "bun:test";
import { claudeQuotaOf } from "./claude";

const NOW = new Date("2026-12-10T12:00:00Z");
const reply = (result: string, fields = {}) =>
  JSON.stringify({
    local_command: "usage",
    num_turns: 0,
    result,
    total_cost_usd: 0,
    ...fields,
  });

test("claude-quota-reserve-stops-heavy-work: usage reads the fullest subscription window, not a model-specific allowance", () => {
  expect(
    claudeQuotaOf(
      reply(
        [
          "Current session: 24% used · resets Dec 10 at 1:30pm (UTC)",
          "Current week (all models): 81% used · resets Dec 16 at 12pm (UTC)",
          "Current week (Fable): 99% used · resets Dec 16 at 12pm (UTC)",
        ].join("\n")
      ),
      NOW
    )
  ).toEqual({ resetsAt: "2026-12-16T12:00:00.000Z", used: 81 });
});

test("Claude usage refuses model replies, cost, missing limits and malformed JSON", () => {
  for (const text of [
    "not json",
    reply("no plan limits"),
    reply("Current week (all models): 90% used · resets Feb 31 at 12pm (UTC)"),
    reply("", { num_turns: 1 }),
    reply("", { total_cost_usd: 1 }),
  ]) {
    expect(claudeQuotaOf(text, NOW)).toBeUndefined();
  }
});

test("Claude usage reads midnight, noon and a weekly reset across New Year", () => {
  expect(
    claudeQuotaOf(
      reply("Current week (all models): 75% used · resets Jan 2 at 12am (UTC)"),
      new Date("2026-12-30T12:00:00Z")
    )
  ).toEqual({ resetsAt: "2027-01-02T00:00:00.000Z", used: 75 });
});

test("an expired December quota window is not held for another year in January", () => {
  expect(
    claudeQuotaOf(
      reply(
        "Current week (all models): 99% used · resets Dec 31 at 12pm (UTC)"
      ),
      new Date("2027-01-01T12:00:00Z")
    )
  ).toBeUndefined();
});
