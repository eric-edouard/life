import { join } from "node:path";
import { readJson, writeJson } from "../../core/files";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isOwnLife } from "../../core/platform";
import { locked } from "../../memory/store/memory-lock";

/** A release step commits replay-safe bounded slices; only this runner commits its cursor or completion. */
interface ReleaseStep {
  budget: number;
  id: string;
  mode: "cutover" | "after-start";
  retire: string;
  run: (input: {
    cursor: unknown;
    budget: number;
  }) => Promise<{ cursor: unknown; done: boolean; processed: number }>;
}
type State = Record<string, { cursor: unknown; done: boolean }>;
const STATE = join(LIFE_STATE_DIR, "release-steps.json");
/** Transformations belong to B-MIGRATION; no historical work is registered by the host foundation. */
const RELEASE_STEPS: readonly ReleaseStep[] = [];

const RETIREMENT = /^\d{4}-\d{2}-\d{2}$/u;
/** Shape at every start; expiry only when given `today`: the gate's test, so an old step fails the check, never a start. */
const validateReleaseSteps = (
  steps: readonly ReleaseStep[],
  today?: string
): void => {
  const ids = new Set<string>();
  for (const step of steps) {
    if (
      ids.has(step.id) ||
      !step.id ||
      !Number.isSafeInteger(step.budget) ||
      step.budget < 1 ||
      !RETIREMENT.test(step.retire) ||
      !Number.isFinite(Date.parse(step.retire)) ||
      (today !== undefined && step.retire <= today)
    ) {
      throw new Error(`invalid or expired release step: ${step.id}`);
    }
    ids.add(step.id);
  }
};

const validateSlice = (
  step: ReleaseStep,
  result: Awaited<ReturnType<ReleaseStep["run"]>>
): void => {
  if (
    !Number.isSafeInteger(result.processed) ||
    result.processed < 0 ||
    result.processed > step.budget ||
    (!result.done && result.processed === 0)
  ) {
    throw new Error(`release slice exceeded its work contract: ${step.id}`);
  }
};

/** Cutover holds the whole-run barrier across bounded slices; after-start work commits one slice per tick. */
const runReleaseSteps = async (
  mode: ReleaseStep["mode"],
  steps = RELEASE_STEPS,
  deps = {
    authorized: (): boolean => IS_COMPILED_HELPER && isOwnLife(),
    barrier: locked,
    read: () => readJson<State>(STATE) ?? {},
    write: (state: State): void => writeJson(STATE, state),
  }
): Promise<void> => {
  validateReleaseSteps(steps);
  // Finished steps ask nothing of this process: a checkout's `bun life …` runs once every step of `mode` is done.
  const done = deps.read();
  if (
    !steps.some((step): boolean => step.mode === mode && !done[step.id]?.done)
  ) {
    return;
  }
  if (!deps.authorized()) {
    throw new Error("release steps require the installed Life helper");
  }
  const completed = await deps.barrier(async (): Promise<boolean> => {
    const state = deps.read();
    for (const step of steps) {
      if (step.mode !== mode || state[step.id]?.done) {
        continue;
      }
      for (let pending = true; pending; ) {
        // biome-ignore lint/performance/noAwaitInLoops: each slice resumes its preceding durable cursor under the same barrier
        const result = await step.run({
          budget: step.budget,
          cursor: state[step.id]?.cursor,
        });
        validateSlice(step, result);
        state[step.id] = { cursor: result.cursor, done: result.done };
        deps.write(state);
        pending = mode === "cutover" && !result.done;
      }
    }
    return true;
  });
  if (mode === "cutover" && completed !== true) {
    throw new Error("release cutover is waiting for the memory lock");
  }
};

export type { ReleaseStep };

export { RELEASE_STEPS, runReleaseSteps, validateReleaseSteps };
