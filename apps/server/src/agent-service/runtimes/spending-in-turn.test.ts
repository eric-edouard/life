import { expect, test } from "bun:test";

import { inTurnSpendingStop } from "./spending-in-turn";

// Regression case: spending-reports-heard-together. T3 can deliver several usage reports in one frame (a reconnect's
// replay too); the second, heard while the first was being checked, took the first's under-the-line answer and was
// never checked itself: $0.32 then $0.64 against a $0.50 line never stopped.
test("spending-reports-heard-together: a higher amount heard while a check is out is checked before an under-the-line answer", async () => {
  const asked: number[] = [];
  const stop = inTurnSpendingStop(
    { key: "trn_test", url: "http://127.0.0.1:1" },
    (_, usd) => {
      asked.push(usd);
      return Promise.resolve(usd > 0.5 ? "Stop: past the line." : undefined);
    }
  );
  const first = stop.heard(0.32);
  const second = stop.heard(0.64);
  expect(await first).toBe("Stop: past the line.");
  expect(await second).toBe("Stop: past the line.");
  expect(asked).toEqual([0.32, 0.64]);
  expect(stop.stop).toBe("Stop: past the line.");
});

test("a failed check is let go: the next report asks again", async () => {
  let calls = 0;
  const stop = inTurnSpendingStop(
    { key: "trn_test", url: "http://127.0.0.1:1" },
    () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("down"))
        : Promise.resolve(undefined);
    }
  );
  await expect(stop.heard(0.1)).rejects.toThrow("down");
  expect(await stop.heard(0.2)).toBeUndefined();
  expect(calls).toBe(2);
});
