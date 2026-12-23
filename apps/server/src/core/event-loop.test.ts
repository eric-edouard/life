import { expect, spyOn, test } from "bun:test";
import { setTimeout as pause } from "node:timers/promises";

import { letWaitingRequestsRun, watchHolds } from "./event-loop";
import * as logs from "./log";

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
    expect(held[0]?.[1]).toMatchObject({ cpuMs: expect.any(Number) });
  } finally {
    stop();
    logged.mockRestore();
  }
});

test("live-words-wait-for-the-thread: a forwarded request is answered before a long read's last step", async () => {
  const voice = Bun.serve({ fetch: () => new Response("words"), port: 0 });
  const gateway = Bun.serve({
    fetch: () => fetch(`http://127.0.0.1:${voice.port}/`),
    port: 0,
  });
  try {
    let isAnswered = false;
    const words = fetch(`http://127.0.0.1:${gateway.port}/`).then((r) => {
      isAnswered = r.ok;
    });
    let steps = 0;
    while (!isAnswered && steps < 20) {
      work(50);
      steps += 1;
      await letWaitingRequestsRun();
    }
    expect(steps).toBeLessThan(20);
    await words;
  } finally {
    await Promise.all([gateway.stop(true), voice.stop(true)]);
  }
});
