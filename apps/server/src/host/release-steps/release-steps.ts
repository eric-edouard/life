import { join } from "node:path";
import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { IS_COMPILED_HELPER, LIFE_STATE_DIR } from "../../core/paths";
import { isOwnLife, systemZone } from "../../core/platform";
import { locked } from "../../memory/store/memory-lock";
import { wall } from "../../memory/time/zone-store";

/** A release step commits replay-safe bounded slices; only this runner commits its cursor or completion. */
export interface ReleaseStep {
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
export const RELEASE_STEPS: readonly ReleaseStep[] = [];

const RETIREMENT = /^\d{4}-\d{2}-\d{2}$/;
export function validateReleaseSteps(
  steps: readonly ReleaseStep[],
  today = wall(clock().toISOString(), systemZone()).day
) {
  const ids = new Set<string>();
  for (const step of steps) {
    if (
      ids.has(step.id) ||
      !step.id ||
      !Number.isSafeInteger(step.budget) ||
      step.budget < 1 ||
      !RETIREMENT.test(step.retire) ||
      !Number.isFinite(Date.parse(step.retire)) ||
      step.retire <= today
    ) {
      throw new Error(`invalid or expired release step: ${step.id}`);
    }
    ids.add(step.id);
  }
}

/** Cutover holds the whole-run barrier across bounded slices; after-start work commits one slice per tick. */
export async function runReleaseSteps(
  mode: ReleaseStep["mode"],
  steps = RELEASE_STEPS,
  deps = {
    authorized: () => IS_COMPILED_HELPER && isOwnLife(),
    barrier: locked,
    read: () => readJson<State>(STATE) ?? {},
    today: () => wall(clock().toISOString(), systemZone()).day,
    write: (state: State) => writeJson(STATE, state),
  }
) {
  validateReleaseSteps(steps, deps.today());
  if (!steps.some((step) => step.mode === mode)) {
    return;
  }
  if (!deps.authorized()) {
    throw new Error("release steps require the installed Life helper");
  }
  const completed = await deps.barrier(async () => {
    const state = deps.read();
    for (const step of steps) {
      if (step.mode !== mode || state[step.id]?.done) {
        continue;
      }
      do {
        // biome-ignore lint/performance/noAwaitInLoops: each slice resumes its preceding durable cursor under the same barrier
        const result = await step.run({
          budget: step.budget,
          cursor: state[step.id]?.cursor,
        });
        if (
          !Number.isSafeInteger(result.processed) ||
          result.processed < 0 ||
          result.processed > step.budget ||
          (!result.done && result.processed === 0)
        ) {
          throw new Error(
            `release slice exceeded its work contract: ${step.id}`
          );
        }
        state[step.id] = { cursor: result.cursor, done: result.done };
        deps.write(state);
      } while (mode === "cutover" && !state[step.id]?.done);
    }
    return true;
  });
  if (mode === "cutover" && completed !== true) {
    throw new Error("release cutover is waiting for the memory lock");
  }
}
