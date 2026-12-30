import { expect, setSystemTime, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LOG_DIR } from "../core/log";
import { setSettings, settings } from "../core/settings";
import { monthBudgetOf, spendGuard } from "../host/health/spending";

test("month-budget-counts-live-spend: today's bill stops heavy work without changing public closed-day projections", async () => {
  const before = settings().budget;
  const day = "2020-07-10";
  const file = join(LOG_DIR, `${day}.jsonl`);
  setSystemTime(new Date(`${day}T12:00:00Z`));
  mkdirSync(LOG_DIR, { recursive: true });
  try {
    setSettings({ budget: { monthlyUsd: 5 } });
    const closed = monthBudgetOf(day);
    writeFileSync(
      file,
      `${JSON.stringify({
        engine: "openrouter",
        kind: "model.run",
        run: "made-up-run",
        spentByRouter: {
          openrouter: {
            costUsd: 5,
            isPriced: true,
            tokens: { cached: 0, input: 1, output: 1 },
          },
        },
        time: `${day}T11:00:00Z`,
      })}\n`
    );
    await expect(spendGuard("openrouter", day)).rejects.toThrow(
      "this month's amount is spent"
    );
    expect(monthBudgetOf(day)).toEqual(closed);
    writeFileSync(
      file,
      `${JSON.stringify({ engine: "claude", kind: "model.run", model: "sonnet", run: "made-up-run", time: `${day}T11:00:00Z`, tokens: { cached: 0, input: 1000, output: 1000 } })}\n`
    );
    await spendGuard("openrouter", day);
    expect(monthBudgetOf(day)).toEqual(closed);
  } finally {
    rmSync(file, { force: true });
    setSettings({ budget: before ?? null });
    setSystemTime();
  }
});
