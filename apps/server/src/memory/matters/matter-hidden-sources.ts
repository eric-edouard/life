import { parseSourcedRef } from "../../core/source-name";
import { parseTurnRef } from "../../sources/voice-server/voice-turns";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import type { HiddenIds } from "../index/hidden-source-reads";
import { hiddenIdsIn } from "../index/hidden-source-reads";
import { readIndex } from "../store/read-index";
import type { MatterStepNow } from "./matter-steps";
import type { MatterView } from "./matters";

// Matters as memory's read doors show them while he hides a source (`memory.hiddenSources`): a step resting on a
// hidden source is left out, and a matter left with no step goes. The matter log, its index and the book's builders
// stay raw (`.claude/rules/memory.md`, "Hidden sources"), so showing the source again brings every step back at once.

/** Whether a step rests on a hidden source: its channel, its message's source, or its observation, episode or unit. */
export const isStepHiddenOf =
  (hidden: readonly string[], ids: HiddenIds) =>
  (s: Pick<MatterStepNow, "channel" | "ref">): boolean => {
    if (s.channel !== undefined && hidden.includes(s.channel)) {
      return true;
    }
    if (hidden.includes("voice") && parseTurnRef(s.ref) !== null) {
      return true;
    }
    const sourced = parseSourcedRef(s.ref);
    if ("source" in sourced) {
      return hidden.includes(sourced.source);
    }
    return (
      ids.observations.has(s.ref) ||
      ids.episodes.has(s.ref) ||
      ids.units.has(s.ref)
    );
  };

/** `isStepHiddenOf` as the index holds `hidden`'s records now; no read while nothing is hidden. */
export const readHiddenSteps = (
  hidden: readonly string[]
): ReturnType<typeof isStepHiddenOf> =>
  isStepHiddenOf(
    hidden,
    (hidden.length === 0
      ? null
      : readIndex((db) => hiddenIdsIn(db, hidden))) ?? {
      episodes: new Set<string>(),
      observations: new Set<string>(),
      units: new Set<string>(),
    }
  );

/** `v` without its hidden steps (`isHidden`); undefined when it had steps and none is left. Pure. */
export function visibleMatterOf<
  V extends Pick<MatterView, "newestOpenStep" | "openSteps" | "steps">,
>(v: V, isHidden: (s: MatterStepNow) => boolean): V | undefined {
  const steps = v.steps.filter((s) => !isHidden(s));
  if (steps.length === v.steps.length) {
    return v;
  }
  if (steps.length === 0) {
    return undefined;
  }
  const openSteps = v.openSteps.filter((s) => !isHidden(s));
  return {
    ...v,
    newestOpenStep:
      v.newestOpenStep && isHidden(v.newestOpenStep)
        ? openSteps.at(-1)
        : v.newestOpenStep,
    openSteps,
    steps,
  };
}

/** The matter book as memory's read doors show it: `book` itself while nothing is hidden. */
export function visibleMatterBookOf<
  V extends Pick<MatterView, "newestOpenStep" | "openSteps" | "steps">,
>(book: readonly V[], hidden: readonly string[] = hiddenSourcesNow()): V[] {
  if (hidden.length === 0) {
    return [...book];
  }
  const isHidden = readHiddenSteps(hidden);
  return book.flatMap((v) => visibleMatterOf(v, isHidden) ?? []);
}
