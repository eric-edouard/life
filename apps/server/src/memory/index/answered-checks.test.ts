import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Correction } from "../../records/correction";
import type { FactCheckAnswer } from "../../records/fact-check-answer";
import { countReads, rowsFrom } from "../../test-data/read-counter";
import { readAnsweredCorrections } from "../corrections/corrections";
import { FACT_CHECK_ANSWERS, FACT_CHECKS } from "../store/memory-paths";
import { readAnsweredCorrectionsPage } from "./answered-checks";

let path = "";
let checksBefore: string | undefined;

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "life-answered-")), "i.sqlite");
  checksBefore = existsSync(FACT_CHECKS)
    ? readFileSync(FACT_CHECKS, "utf8")
    : undefined;
  mkdirSync(dirname(FACT_CHECKS), { recursive: true });
  writeFileSync(FACT_CHECKS, "");
});

afterEach(() => {
  rmSync(dirname(path), { force: true, recursive: true });
  rmSync(FACT_CHECK_ANSWERS, { force: true });
  if (checksBefore === undefined) {
    rmSync(FACT_CHECKS, { force: true });
  } else {
    writeFileSync(FACT_CHECKS, checksBefore);
  }
});

const ref = (n: number) => `obs_${String(n).padStart(12, "0")}`;
const at = (minute: number) =>
  new Date(Date.UTC(2031, 0, 1, 0, minute)).toISOString();
const answer = (
  n: number,
  minute: number,
  a: FactCheckAnswer["answer"] = "false"
): FactCheckAnswer => ({
  answer: a,
  at: at(minute),
  ref: ref(n),
  schemaVersion: 1,
});
const writeAnswers = (rows: FactCheckAnswer[]) =>
  writeFileSync(
    FACT_CHECK_ANSWERS,
    rows.map((r) => `${JSON.stringify(r)}\n`).join("")
  );
const refsOf = (cs: Correction[]) =>
  cs.flatMap((c) => ("observations" in c ? c.observations : []));

/** Every page to the end, `before` the last row's `at` each time, as B-HOST's generator reads them. */
const allPages = (limit: number, keep?: (c: Correction) => boolean) => {
  const out: Correction[] = [];
  let before: string | undefined;
  for (;;) {
    const page = readAnsweredCorrectionsPage({ before, keep, limit }, path);
    out.push(...page.corrections);
    if (!page.more) {
      return out;
    }
    before = page.corrections.at(-1)?.at;
  }
};

test("answered-corrections-page-newest-first: a superseded answer is gone, an out-of-order `at` comes back by `at`", () => {
  writeAnswers([
    answer(1, 10),
    answer(2, 30),
    answer(3, 5),
    answer(1, 20, "outdated"),
  ]);
  const page = readAnsweredCorrectionsPage({ limit: 10 }, path);
  expect(page.more).toBe(false);
  expect(page.corrections.map((c) => [refsOf([c])[0], c.kind, c.at])).toEqual([
    [ref(2), "wrong", at(30)],
    [ref(1), "outdated", at(20)],
    [ref(3), "wrong", at(5)],
  ]);
});

test("answered-corrections-page-over-fetches-past-hidden: rows `keep` rejects are skipped and the page is still `limit` long", () => {
  writeAnswers([1, 2, 3, 4, 5, 6].map((n) => answer(n, 60 - n)));
  const hidden = new Set([ref(1), ref(2), ref(4)]);
  const page = readAnsweredCorrectionsPage(
    { keep: (c) => !hidden.has(refsOf([c])[0] ?? ""), limit: 2 },
    path
  );
  expect(refsOf(page.corrections)).toEqual([ref(3), ref(5)]);
  expect(page.more).toBe(true);
});

test("answered-corrections-page-keeps-instant-whole: rows at the last kept instant come together, the next page starts older", () => {
  writeAnswers([answer(1, 9), answer(2, 9), answer(3, 9), answer(4, 1)]);
  const page = readAnsweredCorrectionsPage({ limit: 2 }, path);
  expect(refsOf(page.corrections)).toEqual([ref(1), ref(2), ref(3)]);
  expect(page.more).toBe(true);
  const next = readAnsweredCorrectionsPage({ before: at(9), limit: 2 }, path);
  expect(refsOf(next.corrections)).toEqual([ref(4)]);
  expect(next.more).toBe(false);
});

test("answered-corrections-page-ending-check-reads-outdated: true on an ending check reads as outdated, false as nothing", () => {
  writeFileSync(
    FACT_CHECKS,
    [1, 2]
      .map(
        (n) =>
          `${JSON.stringify({
            at: at(0),
            date: "2031-01-01",
            endedBy: ref(90 + n),
            group: "episodes",
            kind: "fact",
            ref: ref(n),
            schemaVersion: 1,
            source: null,
            text: "Life thinks this is done: a made-up step.",
            units: ["unit_000000000001"],
          })}\n`
      )
      .join("")
  );
  writeAnswers([answer(1, 3, "true"), answer(2, 4, "false")]);
  const page = readAnsweredCorrectionsPage({ limit: 5 }, path);
  expect(page.corrections.map((c) => [refsOf([c])[0], c.kind])).toEqual([
    [ref(1), "outdated"],
  ]);
});

test("answered-corrections-page-bounded: a page decodes the same rows over 10x older answers; the whole fold and an offset reader do not", async () => {
  const history = (older: number) => [
    ...Array.from({ length: older }, (_, i) => answer(100 + i, 1)),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => answer(n, 100 - n)),
  ];
  const pageRows = async (older: number) => {
    writeAnswers(history(older));
    readAnsweredCorrectionsPage({ limit: 1 }, path); // sync outside the count
    const count = await countReads(() => {
      let before: string | undefined;
      for (let i = 0; i < 3; i += 1) {
        const page = readAnsweredCorrectionsPage({ before, limit: 3 }, path);
        before = page.corrections.at(-1)?.at;
      }
    });
    return rowsFrom(count, "answered_checks");
  };
  const fold = async (older: number) => {
    writeAnswers(history(older));
    return (await countReads(() => readAnsweredCorrections())).decoded;
  };
  /** A fixture reader by `offset`: SQLite steps past every row of the earlier pages, as this reads them. */
  const offsetRows = (older: number) => {
    writeAnswers(history(older));
    const all = readAnsweredCorrections().toSorted((a, b) =>
      b.at.localeCompare(a.at)
    );
    return [0, 1, 2].map((p) => all.slice(0, (p + 1) * 3).length);
  };
  expect(await pageRows(10)).toBe(await pageRows(100));
  expect(await fold(100)).toBeGreaterThan(await fold(10));
  const [, , third] = offsetRows(10);
  expect(third).toBeGreaterThan(3 + 1);
});

test("answered-corrections-same-as-fold: paging to the end with limit 1, 2 and 7 is the fold stably sorted by `at` desc, same order", () => {
  writeAnswers([
    answer(1, 10),
    answer(2, 10, "partly"),
    answer(3, 40, "true"),
    answer(4, 20, "outdated"),
    answer(5, 20),
    answer(2, 15, null),
    answer(6, 10, "skip"),
    answer(7, 10),
    answer(8, 50),
    answer(5, 25, "false"),
  ]);
  const fold = readAnsweredCorrections().toSorted((a, b) =>
    b.at.localeCompare(a.at)
  );
  for (const limit of [1, 2, 7]) {
    expect(allPages(limit)).toEqual(fold);
  }
});
