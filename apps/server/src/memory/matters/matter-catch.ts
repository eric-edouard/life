import { clock, DAY } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isModelProviderReachable } from "../../models/llm";
import type { Unit } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import type { Truth } from "../identity/read-truth";
import { isArriving } from "../intake/arrival-gate";
import type { InstructionMatterOps } from "../ledger/apply-instruction";
import type { OwnerInstruction } from "../ledger/instructions";
import { instructionsOn, matterRulesNow } from "../ledger/instructions";
import { readPeople } from "../people/read-people";
import { MATTER_LOG } from "../store/memory-paths";
import { dayNow } from "../time/zone-store";
import type { Evidence } from "../units/gather";
import { gather } from "../units/gather";
import type { SourceLine } from "../units/quote-check";
import { kindOf, quietly } from "../units/sources";
import { chatLines, spokenLines } from "../units/unit-words";
import type { Resolve } from "../units/units";
import { isFrozen } from "../units/units";
import {
  chatItemOf,
  chunksOf,
  forgetWrittenBeforeStale,
  MAX_REJECTED_TRIES,
  readChunkChars,
  screenChunk,
  screenChunks,
} from "./matter-arrival";
import type { MatterBatchItem } from "./matter-candidates";
import { recordMatterControl } from "./matter-controls";
import { isOpenMatter } from "./matter-events";
import type { FilterAsk } from "./matter-filter";
import { matterSubjectOf } from "./matter-filter";
import { readOpenMatters } from "./matter-index-reads";
import type { ObserverAsk } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";

// Re-screens recent history (last `CATCH_DAYS` days) when he adds a new `catch` instruction,
// reusing `screenChunk` & `screenChunks` from `matter-arrival.ts` directly on `MatterNow`.

export const CATCH_DAYS = 14;
export const MAX_CATCH_CHUNKS = 25;
const UNIT_BLIND = /^(project|matter):/;

/** Screens units of `evidence` in the scope of `catch` rule `line`, newest first, up to `MAX_CATCH_CHUNKS`. */
export async function catchUpOnRule(
  line: Pick<OwnerInstruction, "scope">,
  evidence: Pick<Evidence, "built">,
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
    truth: Truth;
  },
  opts: {
    file?: string;
    filterAsk?: FilterAsk;
    indexFile?: string;
    now?: Date;
    observerAsk?: ObserverAsk;
    readers?: ObserverReaders;
    spoken?: (units: Unit[]) => Promise<ReadonlyMap<string, SourceLine[]>>;
  } = {}
) {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const built = UNIT_BLIND.test(line.scope)
    ? evidence.built
    : evidence.built.filter(
        ({ unit }) =>
          instructionsOn([line], {
            channels: [unit.source, unit.key],
            people: unit.people.map((p) => people.refOf(p)),
          }).length > 0
      );
  const kept = built.filter((b) => !b.unit.drop);
  const chatItems = kept
    .filter((b) => isArriving(b.unit.source))
    .flatMap((b) =>
      chatLines(b, people.resolve).map((l) => chatItemOf(b, l, people))
    );
  const his = new Set(
    kept.filter((b) => b.unit.stats.fromMe > 0).map((b) => b.unit.key)
  );
  const voice = kept.filter(
    (b) =>
      kindOf(b.unit.source) === "voice" &&
      !isFrozen(b.unit) &&
      his.has(b.unit.key)
  );
  const spoken = await (
    opts.spoken ??
    ((units: Unit[]) => spokenLines(units, people.resolve, people.truth))
  )(voice.map((b) => b.unit));
  const voiceItems = voice.flatMap((b) =>
    (spoken.get(b.unit.id) ?? []).map((l) => chatItemOf(b, l, people, l.ref))
  );
  const items = [...chatItems, ...voiceItems].sort((a, b) =>
    b.at.localeCompare(a.at)
  );
  const all =
    items.length > 0
      ? chunksOf(
          items,
          readChunkChars(file, matterRulesNow(now), opts.indexFile)
        )
      : [];
  const chunks = all.slice(0, MAX_CATCH_CHUNKS);
  let unseen = 0;
  const screenUntilSeen = async (chunk: MatterBatchItem[]) => {
    let applied = 0;
    let reviewed = false;
    for (let tries = 1; ; tries += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each try sees the last one's writes
      const res = await screenChunk(chunk, file, people.refOf, {
        ...opts,
        now,
      });
      applied += res.applied;
      reviewed ||= res.reviewed;
      if (res.isSeen || tries >= MAX_REJECTED_TRIES) {
        if (!res.isSeen) {
          unseen += 1;
          forgetWrittenBeforeStale(chunk, file);
        }
        return { applied, isSeen: res.isSeen, reviewed };
      }
    }
  };
  const { applied } = await screenChunks(chunks, screenUntilSeen);
  return {
    applied,
    cut: all.length - chunks.length,
    items: chunks.flat().length,
    unseen,
  };
}

/** What his instruction does to the matters of `file`: a rule's dismissals (`applyRuleToOpenMatters`), a `catch`'s catch-up through `readers`. */
export const matterOpsOf = (
  readers?: ObserverReaders,
  file = MATTER_LOG
): InstructionMatterOps => ({
  dismiss: (id, by) =>
    recordMatterControl(id, { by, kind: "dismiss" }, { file })?.now,
  readOpen: () => readOpenMatters(deletionsNow(), file).filter(isOpenMatter),
  startCatchUp: async (line) => {
    try {
      if (line.effect !== "catch" || !(await isModelProviderReachable())) {
        return;
      }
      const now = clock();
      const people = await readPeople();
      const evidence = await gather(
        {
          from: dayNow(new Date(now.getTime() - (CATCH_DAYS - 1) * DAY)),
          to: dayNow(now),
        },
        people,
        { files: false, log: quietly }
      );
      const res = await catchUpOnRule(line, evidence, people, { now, readers });
      log("matter.catch", { rule: line.id, ...res });
    } catch (e) {
      log("run.error", { ...errorOf(e), rule: line.id, step: "matter.catch" });
    }
  },
  subjectOf: matterSubjectOf,
});
