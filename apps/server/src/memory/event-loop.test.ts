import { expect, test } from "bun:test";

import { letWaitingRequestsRun } from "./event-loop";

const work = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Holds the process, as a long read does.
  }
};

test("live-words-wait-for-the-thread: a forwarded request is answered before a long read's last step", async () => {
  const voice = Bun.serve({ fetch: () => new Response("words"), port: 0 });
  const gateway = Bun.serve({
    fetch: () => fetch(`http://127.0.0.1:${voice.port}/`),
    port: 0,
  });
  try {
    const answer = { isHere: false };
    const words = fetch(`http://127.0.0.1:${gateway.port}/`).then((r) => {
      answer.isHere = r.ok;
    });
    let steps = 0;
    while (!answer.isHere && steps < 20) {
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
