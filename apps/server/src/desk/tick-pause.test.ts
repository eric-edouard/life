import { expect, test } from "bun:test";
import { pauseTick, wakeTick } from "./tick-pause";

// The desk's pause between ticks ends on a wake, and a wake while a tick runs skips the next pause: his complaint is
// received at once, never a tick later.

test("a wake ends the desk's pause between ticks, and one during a tick skips the next pause", async () => {
  let at = performance.now();
  const paused = pauseTick(10_000);
  wakeTick();
  await paused;
  expect(performance.now() - at).toBeLessThan(100);
  wakeTick();
  at = performance.now();
  await pauseTick(10_000);
  expect(performance.now() - at).toBeLessThan(100);
  at = performance.now();
  await pauseTick(50);
  expect(performance.now() - at).toBeGreaterThanOrEqual(45);
});
