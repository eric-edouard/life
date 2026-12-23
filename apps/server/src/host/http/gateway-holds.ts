import { recordSpan } from "../../core/trace";

// The gateway is one thread: while a read computes, his dictation's live words and every other request wait on it.

const HELD_CHECK_MS = 100;
/** A hold he can notice in his live words. */
const HELD_MS = 500;

/**
 * Logs each time something held this process (`gateway.held`): how long no request could run, and the CPU spent meanwhile.
 * CPU near the hold's length is our own work; far below it, the computer gave this process no time, or slept.
 * The length can be up to one check short, and the CPU is the whole process's, its workers' too.
 */
export function watchHolds() {
  let at = performance.now();
  let cpu = process.cpuUsage();
  const timer = setInterval(() => {
    const now = performance.now();
    const held = now - at - HELD_CHECK_MS;
    if (held >= HELD_MS) {
      const { system, user } = process.cpuUsage(cpu);
      recordSpan("gateway.held", held, {
        counters: { cpuMs: Math.round((system + user) / 1000) },
      });
    }
    at = now;
    cpu = process.cpuUsage();
  }, HELD_CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
