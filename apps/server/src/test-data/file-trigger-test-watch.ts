import "./only-in-tests";
import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";

/** A watch the test speaks for: `hear()` is the event a real watch sends for the file; `fail()` its error. */
export function scriptedWatch() {
  let listener: ((kind: string, file: string) => void) | undefined;
  let latest: EventEmitter | undefined;
  let armed = 0;
  const watch = spyOn(fs, "watch").mockImplementation(((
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
    restore: (): void => {
      watch.mockRestore();
    },
  };
}
