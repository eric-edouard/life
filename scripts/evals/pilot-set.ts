// `bun scripts/evals/pilot-set.ts <name> [--rich <n>] [--plain <n>]`: saves a test set for the pilot, picked from the
// mentions read's replies memory stores (`memory/read-replies/`, `exchange-reads.ts`): the `--rich` batches holding the
// most of the codes with few cases and `--plain` ordinary ones, in an order that never changes; or, with
// `--codes <a,b> [--each <n>]`, the `n` batches holding the most of each code named.
// A set's batch is small (exchanges in a row up to `PER_CALL` messages), so a call takes a minute, not ten. They are saved
// whole in his data, so every later try reads the file, never his sources. Prints counts, never a word or a name.

import { writeJson } from "@life/server/src/core/files";
import { digest } from "@life/server/src/core/hash";
import { packed } from "@life/server/src/core/lists";
import {
  directChats,
  readWithPeople,
} from "@life/server/src/memory/people/closeness";
import { withOf } from "@life/server/src/memory/people/exchange-reads";
import {
  batchesOf,
  exchangesOf,
  isTwoWay,
} from "@life/server/src/memory/people/exchanges";
import type { CheckedExchange } from "@life/server/src/memory/people/moves";
import { checkedOf } from "@life/server/src/memory/people/moves";
import { readPeople } from "@life/server/src/memory/people/read-people";
import {
  READS,
  readReplies,
} from "@life/server/src/memory/people/read-replies";
import { isPromptVersion } from "@life/server/src/models/prompt-parts";
import type { SourceEvent } from "@life/server/src/records/source";
import { chatGroups, eventKey } from "@life/server/src/records/source";
import { parseScriptArgs } from "../shared/script-cli";
import type { TestSet } from "./memory-pilot";
import { setFile } from "./memory-pilot";

/** Messages a call of the test set holds at most (one longer exchange goes alone): small, so a try takes minutes. */
const PER_CALL = 120;
/** The codes a general sample holds too few of (round 3, 12 Nov 2026). */
const RARE = new Set(["believes", "wants"]);

type Events = Map<string, SourceEvent>;
const rareIn = (x: CheckedExchange) =>
  x.moves.filter((m) => RARE.has(m.code)).length;

/** What memory stores of the mentions read, checked, by the first message of each exchange: the lines of its current prompt. */
const storedOf = (events: Events) =>
  checkedOf(
    readReplies()
      .flat()
      .filter((l) => isPromptVersion(l.madeBy.prompt, READS.mentions.prompt)),
    events
  );

/** How much of what is rare each exchange holds, by its first message. */
const richness = (events: Events) =>
  new Map([...storedOf(events)].map(([first, x]) => [first, rareIn(x)]));

/** The exchanges holding each of `codes`, by their first message. */
function holdersOf(codes: string[], events: Events) {
  const holders = new Map(codes.map((c) => [c, new Set<string>()]));
  for (const [first, x] of storedOf(events)) {
    for (const m of x.moves) {
      holders.get(m.code)?.add(first);
    }
  }
  return holders;
}

const idOf = (exchange: SourceEvent[]) =>
  exchange[0] ? eventKey(exchange[0]) : "";

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      codes: { type: "string" },
      each: { type: "string" },
      plain: { type: "string" },
      rich: { type: "string" },
    },
  });
  const [name] = positionals;
  if (!name) {
    throw new Error(
      "usage: bun scripts/evals/pilot-set.ts <name> [--rich <n>] [--plain <n>] | <name> --codes <a,b> [--each <n>]"
    );
  }
  const { events } = await readWithPeople(new Date(0));
  const people = await readPeople();
  const byKey: Events = new Map(events.map((e) => [eventKey(e), e]));
  const score = richness(byKey);
  const all = [...directChats(events, people.resolve)]
    .filter(([ref]) => ref.startsWith("person:"))
    .flatMap(([ref, messages]) => {
      const withWhom = withOf(ref.slice("person:".length), people);
      return [...chatGroups(messages).values()]
        .filter(isTwoWay)
        .flatMap((chat) =>
          packed(
            batchesOf(exchangesOf(chat)).flat(),
            PER_CALL,
            (x) => x.length
          ).map((batch) => ({
            batch,
            id: batch[0] ? idOf(batch[0]) : "",
            score: batch.reduce((n, x) => n + (score.get(idOf(x)) ?? 0), 0),
            with: withWhom,
          }))
        );
    });
  // With `--codes a,b [--each <n>]`: for each code in turn, the `n` batches not taken yet holding it in
  // the most exchanges, so every code named gets its cases; else the richest overall.
  const codes = values.codes?.split(",") ?? [];
  const holders = holdersOf(codes, byKey);
  const picked = new Set<string>();
  const byCode = codes.flatMap((code) => {
    const held = holders.get(code) ?? new Set();
    const best = all
      .filter((b) => !picked.has(b.id))
      .map((b) => ({ b, n: b.batch.filter((x) => held.has(idOf(x))).length }))
      .filter((x) => x.n > 0)
      .toSorted((x, y) => y.n - x.n || x.b.id.localeCompare(y.b.id))
      .slice(0, Number(values.each ?? 8))
      .map((x) => x.b);
    for (const b of best) {
      picked.add(b.id);
    }
    return best;
  });
  const rich =
    codes.length > 0
      ? byCode
      : all
          .toSorted((a, b) => b.score - a.score || a.id.localeCompare(b.id))
          .slice(0, Number(values.rich ?? 40));
  const taken = new Set(rich.map((b) => b.id));
  const plain = all
    .filter((b) => !taken.has(b.id))
    .toSorted((a, b) =>
      digest("sha1", a.id, 12).localeCompare(digest("sha1", b.id, 12))
    )
    .slice(0, Number(values.plain ?? (codes.length > 0 ? 0 : 15)));
  const set: TestSet = [...rich, ...plain].map((b) => ({
    batch: b.batch,
    with: b.with,
  }));
  writeJson(setFile(name), set);
  console.table([
    {
      batches: set.length,
      exchanges: set.reduce((n, s) => n + s.batch.length, 0),
      leastRich: rich.at(-1)?.score ?? 0,
      messages: set.reduce((n, s) => n + s.batch.flat().length, 0),
      of: all.length,
      people: new Set(set.map((s) => s.with.name)).size,
      richest: rich[0]?.score ?? 0,
    },
  ]);
}
