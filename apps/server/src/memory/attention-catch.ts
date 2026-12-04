import { clock, DAY } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { isOnline } from "../models/llm";
import { isArriving } from "./arrival-gate";
import {
  chatItemOf,
  chunkCharsOf,
  chunksOf,
  screenChunk,
  screenChunks,
} from "./attention-arrival";
import type { FilterAsk } from "./attention-filter";
import type { ObserverAsk, ObserverReaders } from "./attention-observer";
import { readAttentionMatters } from "./attention-store";
import { type Evidence, gather } from "./gather";
import {
  attentionRulesNow,
  instructionsOn,
  type OwnerInstruction,
} from "./instructions";
import { ATTENTION_MATTERS, deletionsNow } from "./memory-files";
import { quietly } from "./sources";
import type { Resolve } from "./units";
import { readPeople } from "./who";
import { chatLines } from "./words";
import { dayNow } from "./zones";

// His `catch` rule ("tell me about X", Nod's "catch this next time") reaches what Life already screened: when he
// records one, the last `CATCH_DAYS` days of chats and mail in its scope go through the arrival's two stages again
// (`screenChunk`), newest first, at most `MAX_CATCH_CHUNKS` calls, never the whole archive. Both stages already read
// his live `catch` rules. Voice is left out: past days of it are not in the watcher's store.

/** How far back a new `catch` rule looks. */
export const CATCH_DAYS = 14;
/** The most chunks one catch re-check screens (40 items each). */
export const MAX_CATCH_CHUNKS = 25;

/** Rule scopes no unit carries (a project's, a matter's): every unit is in them, the model judges. */
const UNIT_BLIND = /^(project|matter):/;

/**
 * Screens again the units of `evidence` in the scope of `catch` rule `line` (its people, its channel or chat), newest
 * items first, at most `MAX_CATCH_CHUNKS` chunks; their revisions appended as the arrival's are. Writes no seen state.
 */
export async function catchUpOnRule(
  line: Pick<OwnerInstruction, "scope">,
  evidence: Pick<Evidence, "built">,
  people: {
    nameOf: (ref: string) => string;
    refOf: (ref: string) => string;
    resolve: Resolve;
  },
  opts: {
    file?: string;
    filterAsk?: FilterAsk;
    now?: Date;
    observerAsk?: ObserverAsk;
    readers?: ObserverReaders;
  } = {}
) {
  const now = opts.now ?? clock();
  const file = opts.file ?? ATTENTION_MATTERS;
  const built = UNIT_BLIND.test(line.scope)
    ? evidence.built
    : evidence.built.filter(
        ({ unit }) =>
          instructionsOn([line], {
            channels: [unit.source, unit.key],
            people: unit.people.map(people.refOf),
          }).length > 0
      );
  // Every line, not only what the arrival's gate lets through: his reply in a chat, or a group he never wrote in, may
  // still hold what his rule asks to catch.
  const items = built
    // Only what arrives (chats and mail, never notes, imports, activity or a work tracker), as the arrival reads.
    .filter((b) => !b.unit.drop && isArriving(b.unit.source))
    .flatMap((b) =>
      chatLines(b, people.resolve).map((l) => chatItemOf(b, l, people))
    );
  const chars = chunkCharsOf(
    readAttentionMatters(deletionsNow(), people.refOf, file),
    attentionRulesNow(now)
  );
  const chunks = chunksOf(
    items.toSorted((a, b) => b.at.localeCompare(a.at)),
    chars
  ).slice(0, MAX_CATCH_CHUNKS);
  const { applied } = await screenChunks(chunks, (chunk) =>
    screenChunk(chunk, file, people.refOf, { ...opts, now })
  );
  return { applied, items: chunks.flat().length };
}

/** After his `catch` rule `line` is recorded: its re-check of the last `CATCH_DAYS` days, un-awaited; a failure is logged. */
export function startCatchUp(line: OwnerInstruction) {
  if (line.effect !== "catch") {
    return;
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
      { files: false, log: quietly, voice: false }
    );
    const res = await catchUpOnRule(line, evidence, people, { now });
    log("attention.catch", { rule: line.id, ...res });
  };
  run().catch((e: Error) =>
    log("run.error", { ...errorOf(e), rule: line.id, step: "attention.catch" })
  );
}
