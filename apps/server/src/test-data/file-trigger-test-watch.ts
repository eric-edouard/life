import "./only-in-tests";
import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";

/** A watch the test speaks for: `hear()` is the event a real watch sends for the file, to every watch armed; `fail()` the latest's error. */
export function scriptedWatch() {
  const listeners: ((kind: string, file: string) => void)[] = [];
  let latest: EventEmitter | undefined;
  let armed = 0;
  const watch = spyOn(fs, "watch").mockImplementation(((
    _: string,
    heard: (typeof listeners)[number]
  ) => {
    listeners.push(heard);
    armed += 1;
    latest = Object.assign(new EventEmitter(), {
      close: () => {
        const at = listeners.indexOf(heard);
        if (at !== -1) {
          listeners.splice(at, 1);
        }
      },
    });
    return latest;
  }) as never);
  return {
    /** How many watches the trigger armed. */
    armed: () => armed,
    fail: () => latest?.emit("error", new Error("made-up")),
    hear: (file = "lines.jsonl") => {
      for (const heard of listeners) {
        heard("change", file);
      }
    },
    restore: (): void => {
      watch.mockRestore();
    },
  };
}
