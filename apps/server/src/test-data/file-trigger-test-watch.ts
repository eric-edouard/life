import "./only-in-tests";
import { spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";

/** A watch the test speaks for: `hear()` is the event a real watch sends for the file, to every watch armed; `fail()` the latest's error. */
export function scriptedWatch() {
  const listeners: ((kind: "change" | "rename", file: string) => void)[] = [];
  let latest: EventEmitter | undefined;
  let armed = 0;
  const fakeWatch: typeof fs.watch = (
    _filename: fs.PathLike,
    optionsOrListener?: unknown,
    listener?: unknown
  ): fs.FSWatcher => {
    const heard =
      typeof optionsOrListener === "function"
        ? optionsOrListener
        : typeof listener === "function"
          ? listener
          : undefined;
    const entry = (kind: "change" | "rename", file: string) => {
      if (heard !== undefined) {
        Reflect.apply(heard, undefined, [kind, file]);
      }
    };
    listeners.push(entry);
    armed += 1;
    const emitter = new EventEmitter();
    const watcher: fs.FSWatcher = Object.assign(emitter, {
      close: () => {
        const at = listeners.indexOf(entry);
        if (at !== -1) {
          listeners.splice(at, 1);
        }
      },
      ref: () => watcher,
      unref: () => watcher,
    });
    latest = emitter;
    return watcher;
  };
  const watch = spyOn(fs, "watch").mockImplementation(fakeWatch);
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
