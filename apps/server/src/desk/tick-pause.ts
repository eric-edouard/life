// The desk helper's pause between ticks (`TICK_MS`, `desk-helper.ts`), cut short by `wakeTick` when something cannot
// wait for it (his complaint, received before the caretaker's next look). A wake while a tick runs ends the next pause
// at once, so it is never lost between the tick's read and its pause.

let wake: (() => void) | undefined;
let isWokenEarly = false;

/** Waits `ms`, or less: until `wakeTick`. */
export function pauseTick(ms: number) {
  if (isWokenEarly) {
    isWokenEarly = false;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wake = undefined;
      resolve();
    };
    const timer = setTimeout(done, ms);
    wake = done;
  });
}

/** Starts the desk's next tick now: its pause ended, or, while a tick runs, the next pause skipped. */
export function wakeTick() {
  if (wake) {
    wake();
  } else {
    isWokenEarly = true;
  }
}
