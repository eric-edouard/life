import "./only-in-tests";

/** Yields event-loop turns (never wall time) until `done` holds, at most `turns` of them. */
export const untilTurns = async (
  done: () => boolean,
  turns = 1000
): Promise<void> => {
  if (turns > 0 && !done()) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return untilTurns(done, turns - 1);
  }
};
