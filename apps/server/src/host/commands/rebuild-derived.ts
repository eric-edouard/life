import { existsSync, renameSync, rmSync } from "node:fs";
import type { DerivedStore } from "../../memory/store/derived-stores";
import { DERIVED_STORES } from "../../memory/store/derived-stores";
import { locked } from "../../memory/store/memory-lock";
import type { ProcessingStepName } from "../night/processing-steps";
import { processingStepOf, stepContext } from "../night/processing-steps";

// `bun life memory rebuild-derived [--only <name>]`: each derived store moved aside, built again by its step (or left
// for its next read), the old copy deleted on success and put back on a failure. Under memory's lock.

const ASIDE = ".rebuild-aside";

/** Whether a step's result says some of its work failed. */
const hasFailed = (result: unknown) =>
  typeof result === "object" &&
  result !== null &&
  "failed" in result &&
  Number(result.failed) > 0;

async function rebuildOne(store: DerivedStore) {
  const moved = store.paths.filter((p) => existsSync(p));
  for (const p of moved) {
    rmSync(`${p}${ASIDE}`, { force: true, recursive: true });
    renameSync(p, `${p}${ASIDE}`);
  }
  try {
    if ("step" in store.rebuild) {
      store.rebuild.cold?.();
      const result = await processingStepOf(
        store.rebuild.step as ProcessingStepName
      ).run(stepContext());
      if (hasFailed(result)) {
        throw new Error(
          `${store.rebuild.step} failed: ${JSON.stringify(result)}`
        );
      }
    }
  } catch (e) {
    for (const p of store.paths) {
      rmSync(p, { force: true, recursive: true });
    }
    for (const p of moved) {
      renameSync(`${p}${ASIDE}`, p);
    }
    throw e;
  }
  for (const p of moved) {
    rmSync(`${p}${ASIDE}`, { force: true, recursive: true });
  }
  return {
    name: store.name,
    rebuiltBy:
      "step" in store.rebuild ? store.rebuild.step : store.rebuild.nextRead,
  };
}

/** Rebuilds every derived store, or the one named `only`; throws when another run holds memory's lock. */
export async function rebuildDerived(only?: string) {
  const stores = DERIVED_STORES.filter((s) => !only || s.name === only);
  if (stores.length === 0) {
    throw new Error(
      `no derived store named ${only} (${DERIVED_STORES.map((s) => s.name).join(", ")})`
    );
  }
  const rebuilt = await locked(async () => {
    const done: Awaited<ReturnType<typeof rebuildOne>>[] = [];
    for (const store of stores) {
      // biome-ignore lint/performance/noAwaitInLoops: one store at a time, each under the same lock
      done.push(await rebuildOne(store));
    }
    return done;
  });
  if (!rebuilt) {
    throw new Error("another run holds memory's lock");
  }
  return rebuilt;
}
