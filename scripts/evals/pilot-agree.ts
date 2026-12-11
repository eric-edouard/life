// `bun scripts/evals/pilot-agree.ts <engine> <engine>`: how far two engines agree on the mentions read of the pilot, over the
// exchanges both read (spec 15: per code, 0.5 or more with another family on at least 30 cases). Reads the trial
// files kept by `memory-pilot.ts`; prints counts, never a word.

import { readWithPeople } from "@life/server/src/memory/people/closeness";
import { READS } from "@life/server/src/memory/people/read-replies";
import { promptText } from "@life/server/src/models/prompt-parts";
import type { SourceEvent } from "@life/server/src/records/source";
import { eventKey } from "@life/server/src/records/source";
import { parseScriptArgs } from "../shared/script-cli";
import { readKept, readSet } from "./memory-pilot";

/** One exchange as an engine read it: the marks it holds, each `<code>|<side>`. */
interface Read {
  marks: Set<string>;
}

/** What a mention is graded as, beside its code: its tone when not neutral, a judgement. */
function gradesOf(move: Record<string, unknown>) {
  return move.code === "mention"
    ? [
        ...(move.tone === "neutral" ? [] : [`mention (${move.tone})`]),
        ...(move.kind === "judgement" ? ["mention (judgement)"] : []),
      ]
    : [];
}

/** Every exchange an engine read, by the key of its first message: its marks (codes and grades). */
const readsOf = (
  engine: string,
  events: Map<string, SourceEvent>,
  wording: string
) =>
  new Map(
    [...readKept(engine, events, wording)].map(([key, x]): [string, Read] => [
      key,
      {
        marks: new Set([
          ...x.moves.map((m) => `${m.code}|${m.by}`),
          ...x.moves.flatMap((m) => gradesOf(m).map((g) => `${g}|${m.by}`)),
        ]),
      },
    ])
  );

/** Cohen's kappa of two yes/no readings: `both` said yes, `a` or `b` alone, over `n` exchanges. */
function kappaOf(both: number, a: number, b: number, n: number) {
  const agree = (both + (n - both - a - b)) / n;
  const yesA = (both + a) / n;
  const yesB = (both + b) / n;
  const chance = yesA * yesB + (1 - yesA) * (1 - yesB);
  return chance === 1 ? 1 : (agree - chance) / (1 - chance);
}

/** One row of the table: a mark, how often each engine made it, and their agreement. */
function rowOf(
  mark: string,
  shared: [Read, Read][],
  has: (r: Read) => boolean
) {
  let both = 0;
  let a = 0;
  let b = 0;
  for (const [x, y] of shared) {
    const [inA, inB] = [has(x), has(y)];
    both += inA && inB ? 1 : 0;
    a += inA && !inB ? 1 : 0;
    b += !inA && inB ? 1 : 0;
  }
  const cases = both + a + b;
  const kappa = Math.round(kappaOf(both, a, b, shared.length) * 100) / 100;
  let mark15 = "not proven (under 15)";
  if (cases >= 30) {
    mark15 = kappa >= 0.5 ? "holds" : "fails";
  } else if (cases >= 15) {
    mark15 = "too few (under 30)";
  }
  return { a: both + a, b: both + b, both, kappa, mark, result: mark15 };
}

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: { set: { type: "string" } },
  });
  const [engineA = "", engineB = ""] = positionals;
  if (!(engineA && engineB)) {
    throw new Error(
      "usage: bun scripts/evals/pilot-agree.ts <engine> <engine> [--set <name>]"
    );
  }
  // With `--set <name>[,<name>]`, only those test sets' exchanges, read from its file: no source is opened.
  const all = values.set
    ? values.set
        .split(",")
        .flatMap((name) => readSet(name).flatMap((s) => s.batch.flat()))
    : (await readWithPeople(new Date(0))).events;
  const events = new Map(all.map((e) => [eventKey(e), e]));
  const wording = promptText(READS.mentions.prompt);
  const a = readsOf(engineA, events, wording);
  const b = readsOf(engineB, events, wording);
  const shared = [...a].flatMap(([id, x]): [Read, Read][] => {
    const y = b.get(id);
    return y ? [[x, y]] : [];
  });
  const marks = [
    ...new Set(shared.flatMap(([x, y]) => [...x.marks, ...y.marks])),
  ].sort();
  console.log(
    `mentions: ${shared.length} exchanges read by both (${engineA} ${a.size}, ${engineB} ${b.size})`
  );
  console.table(marks.map((m) => rowOf(m, shared, (r) => r.marks.has(m))));
}
