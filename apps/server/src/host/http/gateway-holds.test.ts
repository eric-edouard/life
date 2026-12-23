import { expect, spyOn, test } from "bun:test";
import { setTimeout as pause } from "node:timers/promises";

import * as logs from "../../core/log";
import { watchHolds } from "./gateway-holds";

const work = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Holds the process, as a long read does.
  }
};

test("a held process logs gateway.held, with its length and CPU", async () => {
  const logged = spyOn(logs, "log").mockImplementation(() => undefined);
  const stop = watchHolds();
  try {
    await pause(150);
    work(800);
    await pause(150);
    const held = logged.mock.calls.filter(
      ([, fields]) => fields?.op === "gateway.held" && Number(fields.ms) >= 600
    );
    // At least one: a busy computer may hold the process again by itself.
    expect(held.length).toBeGreaterThan(0);
    expect(typeof held[0]?.[1]?.cpuMs).toBe("number");
  } finally {
    stop();
    logged.mockRestore();
  }
});
