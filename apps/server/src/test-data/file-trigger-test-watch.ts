import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on watch
import * as fs from "node:fs";

/** Waits for what a timer or a watch brings; the bound is only how long a failure takes to show. */
export const until = async (done: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting on a timer or a watch
    await Bun.sleep(10);
  }
  return done();
};

/** A watch the test speaks for: `hear()` is the event a real watch sends for the file; `fail()` its error. */
export function scriptedWatch() {
  let listener: ((kind: string, file: string) => void) | undefined;
  let latest: EventEmitter | undefined;
  let armed = 0;
  spyOn(fs, "watch").mockImplementation(((
    _: string,
    heard: typeof listener
  ) => {
    listener = heard;
    armed += 1;
    latest = Object.assign(new EventEmitter(), { close: () => undefined });
    return latest;
  }) as never);
  return {
    /** How many watches the trigger armed. */
    armed: () => armed,
    fail: () => latest?.emit("error", new Error("made-up")),
    hear: (file = "lines.jsonl") => listener?.("change", file),
  };
}
