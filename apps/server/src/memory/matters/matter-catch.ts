import { clock, DAY } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOnline } from "../../models/llm";
import type { Unit } from "../../records/unit";
import { isArriving } from "../arrival-gate";
import { type Evidence, gather } from "../gather";
import {
  instructionsOn,
  matterRulesNow,
  type OwnerInstruction,
} from "../instructions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import type { SourceLine } from "../quote-check";
import type { Truth } from "../read-truth";
import { kindOf, quietly } from "../sources";
import { isFrozen, type Resolve } from "../units";
import { readPeople } from "../who";
import { chatLines, spokenLines } from "../words";
import { dayNow } from "../zones";
import {
  chatItemOf,
  chunkCharsOfMatters,
  chunksOf,
  forgetWrittenBeforeStale,
  MAX_REJECTED_TRIES,
  screenChunk,
  screenChunks,
} from "./matter-arrival";
import type { FilterAsk, MatterBatchItem } from "./matter-filter";
import { MATTER_INDEX, readOpenMattersIndexed } from "./matter-index";
import type { ObserverAsk } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";

// His `catch` rule ("tell me about X", Nod's "catch this next time") reaches what Life already screened: when he
// records one, the last `CATCH_DAYS` days of chats and mail in its scope go through the arrival's two stages again
// (`screenChunk`), newest first, at most `MAX_CATCH_CHUNKS` calls, never the whole archive. Both stages already read
// his live `catch` rules. Voice too, as the arrival reads it: the conversations he spoke in, their turns' lines.

/** How far back a new `catch` rule looks. */
export const CATCH_DAYS = 14;
/** The most chunks one catch re-check screens (40 items each). */
export const MAX_CATCH_CHUNKS = 25;

/** Rule scopes no unit carries (a project's, a matter's): every unit is in them, the model judges. */
const UNIT_BLIND = /^(project|matter):/;

/**
 * Screens again the units of `evidence` in the scope of `catch` rule `line` (its people, its channel or chat), newest
 * items first, at most `MAX_CATCH_CHUNKS` chunks (`cut` counts the rest); their versions appended as the arrival's
 * are, a chunk left unseen screened again up to `MAX_REJECTED_TRIES` times (`unseen` counts those still unseen).
 * Writes no seen state.
 */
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
    /** The voice units' lines (`spokenLines` by default). */
    spoken?: (units: Unit[]) => Promise<ReadonlyMap<string, SourceLine[]>>;
  } = {}
) {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const indexFile =
    opts.indexFile ?? (file === MATTER_LOG ? MATTER_INDEX : `${file}.sqlite`);
  const built = UNIT_BLIND.test(line.scope)
    ? evidence.built
    : evidence.built.filter(
        ({ unit }) =>
          instructionsOn([line], {
            channels: [unit.source, unit.key],
            people: unit.people.map((p) => people.refOf(p)),
          }).length > 0
      );
  // Every line, not only what the arrival's gate lets through: his reply in a chat, or a group he never wrote in, may
  // still hold what his rule asks to catch.
  const kept = built.filter((b) => !b.unit.drop);
  const chatItems = kept
    // Only what arrives (chats and mail, never notes, imports, activity or a retired source), as the arrival reads.
    .filter((b) => isArriving(b.unit.source))
    .flatMap((b) =>
      chatLines(b, people.resolve).map((l) => chatItemOf(b, l, people))
    );
  // His recorded conversations, as the arrival reads them (`readableVoiceOf`): only those he spoke in.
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
  const chars = chunkCharsOfMatters(
    readOpenMattersIndexed(deletionsNow(), file, indexFile),
    matterRulesNow(now)
  );
  const all = chunksOf(
    [...chatItems, ...voiceItems].toSorted((a, b) => b.at.localeCompare(a.at)),
    chars
  );
  const chunks = all.slice(0, MAX_CATCH_CHUNKS);
  let unseen = 0;
  // A chunk left unseen (a stale write, or a refusal with tries left) is screened again at once: nothing else would.
  const screenUntilSeen = async (chunk: MatterBatchItem[]) => {
    let applied = 0;
    let reviewed = false;
    for (let tries = 1; ; tries += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each try sees the last one's versions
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
  // `cut`: the oldest chunks past `MAX_CATCH_CHUNKS`, never screened; `unseen`: those still unseen after their tries.
  return {
    applied,
    cut: all.length - chunks.length,
    items: chunks.flat().length,
    unseen,
  };
}

/**
 * After his `catch` rule `line` is recorded: its re-check of the last `CATCH_DAYS` days, started and not awaited by a
 * server (a command awaits it before it exits); a failure is logged.
 */
export function startCatchUp(line: OwnerInstruction): Promise<void> {
  if (line.effect !== "catch") {
    return Promise.resolve();
  }
  const run = async () => {
    if (!(await isOnline())) {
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
    const res = await catchUpOnRule(line, evidence, people, { now });
    log("matter.catch", { rule: line.id, ...res });
  };
  return run().catch((e: Error) =>
    log("run.error", { ...errorOf(e), rule: line.id, step: "matter.catch" })
  );
}
