import "./only-in-tests";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
  UNRESOLVED,
  VERDICTS,
} from "../memory/store/memory-paths";
import type { Observation } from "../records/observation";
import type { Unit } from "../records/unit";
import { madeBy, unit } from "./record-fixtures";

// Made-up memory for the index's read budgets (G5): units, their observations and readings, appended to the test's
// own memory folder; `clearIndexHistory` removes every file these write.

const hex = (n: number) => n.toString(16).padStart(12, "0");

/** A unit of `day`, numbered `n`, with `people`. */
export const unitOf = (n: number, day: string, people: string[] = []) =>
  unit({
    date: day,
    hash: hex(n).padStart(16, "0"),
    id: `unit_${hex(n)}`,
    key: `chat-${n}`,
    people,
    title: `Errand ${n}`,
  });

/** An observation of `u`, numbered `n`. */
export const observationOf = (
  u: Unit,
  n: number,
  over: Partial<Observation> = {}
): Observation =>
  ({
    area: null,
    at: `${u.date}T10:00:00.000Z`,
    confidence: 0.9,
    date: u.date,
    id: `obs_${hex(n)}`,
    importance: 2,
    madeBy: { ...madeBy, unitHash: u.hash },
    modality: "fact",
    quote: `errand ${n}`,
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: `w${n}` },
    speaker: "unknown:Someone",
    subjects: [],
    text: `An errand numbered ${n} was run.`,
    type: "news",
    tz: "Europe/Paris",
    unit: u.id,
    validFrom: u.date,
    validTo: null,
    when: null,
    ...over,
  }) as Observation;

const line = (x: unknown) => `${JSON.stringify(x)}\n`;

/** Appends units with one observation each (and their readings), numbered from `from`. */
export function appendUnits(
  units: { o?: Partial<Observation>; u: Unit }[],
  from: number
) {
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(OBSERVATIONS, { recursive: true });
  for (const [i, { o, u }] of units.entries()) {
    appendFileSync(join(UNITS, `${u.date}.jsonl`), line(u));
    appendFileSync(
      join(OBSERVATIONS, `${u.date.slice(0, 7)}.jsonl`),
      line(observationOf(u, from + i, o))
    );
    appendFileSync(
      EXTRACTED,
      line({
        at: `${u.date}T12:00:00.000Z`,
        observations: 1,
        prompt: madeBy.prompt,
        run: madeBy.run,
        schemaVersion: 1,
        unit: u.id,
        unitHash: u.hash,
      })
    );
  }
}

/** `n` unrelated units over three days of 2032-02, numbered from 10,000. */
export const appendHistory = (n: number) =>
  appendUnits(
    Array.from({ length: n }, (_, i) => ({
      u: unitOf(10_000 + i, `2032-02-0${(i % 3) + 1}`),
    })),
    10_000
  );

export function clearIndexHistory() {
  for (const dir of [UNITS, OBSERVATIONS, EPISODES]) {
    rmSync(dir, { force: true, recursive: true });
  }
  for (const f of [
    EXTRACTED,
    SUPERSESSIONS,
    CORRECTIONS,
    VERDICTS,
    UNRESOLVED,
    INDEX,
  ]) {
    rmSync(f, { force: true });
  }
}
