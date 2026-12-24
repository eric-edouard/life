import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Guessed } from "./voice-naming-score";
import {
  hideBySound,
  isOnDays,
  prepareTrial,
  reportOf,
  scoreOf,
  spread,
} from "./voice-naming-score";

// Made-up voices: each line is one guess on one voice with what the voice server says of it now.
const g = (voice: string, o: Partial<Guessed> = {}): Guessed => ({
  answer: "person:ann",
  at: "2026-10-10T00:00:00.000Z",
  confidence: "sure",
  keys: [`${voice}#0`],
  likeness: true,
  part: 1,
  person: "person:ann",
  recognized: null,
  voice,
  words: 10,
  ...o,
});

test("the score counts right and wrong per 100 by voice and by guess, with me, no likeness, not relevant, mixed and doubted names apart", () => {
  const s = scoreOf([
    g("a"),
    g("b", { person: "person:bob" }),
    // c: guessed twice, a wrong one then a newer right one: one voice (the newest), two guesses.
    g("c", { at: "2026-10-09T00:00:00.000Z", person: "person:bob" }),
    g("c"),
    g("d", { confidence: "likely", likeness: false, person: "person:bob" }),
    g("e", { confidence: "likely" }),
    g("f", { person: "me" }),
    g("g", { confidence: "weak", person: "person:bob" }),
    g("h", { answer: "not_relevant", person: "person:ann" }),
    g("i", { apart: "mixed" }),
    g("j", { apart: "turn" }),
    g("k", { answer: null, person: "person:ann", recognized: "person:ann" }),
    g("l", { answer: null, person: "person:bob", recognized: "person:ann" }),
  ]);
  // Sure, by voice: a right, b wrong, c right (newest), the others do not count here.
  expect(s.byVoice.sure).toEqual({ n: 3, per100: 33.3, wrong: 1 });
  expect(s.byVoice.likely).toEqual({ n: 2, per100: 50, wrong: 1 });
  // By guess: c counts twice.
  expect(s.byGuess.sure).toEqual({ n: 4, per100: 50, wrong: 2 });
  expect(s.noLikeness.likely).toEqual({ n: 1, per100: 100, wrong: 1 });
  expect(s.meGuesses).toBe(1);
  expect(s.notRelevant).toEqual({ guessed: 1, likely: 0, sure: 1, voices: 1 });
  expect(s.leftOut).toEqual({ mixed: 1, turnByTurn: 1 });
  expect(s.doubted).toEqual({ asked: 2, sameAsVoice: 1 });
  // Words of the answered voices: right a, c, e (30) of a, b, c, d, e, f, g (70).
  expect(s.words).toEqual({ all: 70, right: 30 });
  expect(s.voices).toBe(7);
  expect(reportOf(s).join("\n")).toContain(
    "by voice sure: 1 wrong of 3 (33.3 per 100)"
  );
});

test('the score counts the voices he answered "A stranger" that were guessed a person or him, apart from the wrong counts', () => {
  const stranger = (voice: string, o: Partial<Guessed> = {}) =>
    g(voice, { answer: "unknown", ...o });
  const s = scoreOf([
    stranger("a"),
    stranger("b", { confidence: "likely" }),
    stranger("c", { person: "me" }),
    stranger("d", { confidence: "weak" }),
    stranger("e", { person: "unknown" }),
    g("f"),
  ]);
  expect(s.strangers).toEqual({ likely: 1, sure: 2, voices: 5 });
  // They are not answered persons: nothing of them is wrong or counted there.
  expect(s.voices).toBe(1);
  expect(s.byVoice.sure).toEqual({ n: 1, per100: 0, wrong: 0 });
  expect(reportOf(s).join("\n")).toContain(
    'voices answered "A stranger": 5, guessed as a person or me at sure: 2, at likely: 1'
  );
});

test("the trial folder: a plain new one is accepted; one inside his data, by a link, after a link with .., or through a dangling link, is refused", () => {
  const base = mkdtempSync(join(tmpdir(), "score-link-"));
  const data = join(base, "data");
  mkdirSync(join(data, "docs"), { recursive: true });
  mkdirSync(join(base, "out"));
  symlinkSync(data, join(base, "Life"));
  symlinkSync(join(data, "docs"), join(base, "out", "lnk"));
  symlinkSync(join(data, "nothere"), join(base, "out", "dangling"));
  const refused = (p: string) => () => prepareTrial(p, data);
  // Plain: a folder of its own, made.
  expect(prepareTrial(join(base, "elsewhere", "trial"), data)).toBe(
    realpathSync(join(base, "elsewhere", "trial"))
  );
  expect(refused(join(data, "memory", "trial"))).toThrow();
  expect(refused(join(base, "Life", "docs"))).toThrow();
  expect(refused(join(base, "Life", "docs", "new", "deeper"))).toThrow();
  // `..` after a link would leave the link's folder for data/: refused before anything is resolved or made.
  expect(refused(`${join(base, "out", "lnk")}/../trial`)).toThrow("`..`");
  expect(existsSync(join(data, "trial"))).toBe(false);
  // A dangling link into his data: whatever mkdir does with it, nothing is left in his data.
  expect(refused(join(base, "out", "dangling", "trial"))).toThrow();
  expect(existsSync(join(data, "nothere"))).toBe(false);
});

test("by group: one card per part and answer, its name the one person its sure or likely guesses agree on", () => {
  const s = scoreOf([
    // Part 1, Ann's voices: both guessed Ann (one weak Bob guess counts for nothing): shown, right.
    g("a"),
    g("b", { confidence: "likely" }),
    g("c", { confidence: "weak", person: "person:bob" }),
    // Part 2, Ann's voices: Ann and Bob disagree: nothing shown.
    g("d", { part: 2 }),
    g("e", { part: 2, person: "person:bob" }),
    // Part 3, a voice he said is no one he cares about, guessed Bob: shown, wrong.
    g("f", { answer: "not_relevant", part: 3, person: "person:bob" }),
    // An older guess of a voice in another part counts for nothing: its newest is in part 1.
    g("b", { at: "2026-10-09T00:00:00.000Z", part: 5, person: "person:bob" }),
    // Part 4, only "unknown" and me: "me" is shown (wrong against Ann's answer).
    g("g", { part: 4, person: "unknown" }),
    g("h", { part: 4, person: "me" }),
  ]);
  // All three shown cards hold a sure guess of their person: one right of three, under the bar.
  expect(s.byGroup).toEqual({
    groups: 4,
    likely: { n: 0, right: 0 },
    right: 1,
    shown: 3,
    sure: { n: 3, right: 1 },
  });
  const report = reportOf(s).join("\n");
  expect(report).toContain(
    "by group: 4 answered groups, a name shown on 3, his answer on 1"
  );
  expect(report).toContain(
    "by group sure: 1 right of 3 (33 in 100), bar 97: under"
  );
  expect(report).toContain(
    "by group likely: 0 right of 0 (- in 100), bar 85: -"
  );
});

test("by group reads each turn's newest guess, as the card does: a voice whose turns are guessed two people shows no name", () => {
  const s = scoreOf([
    // Voice x, two turns: the newest guess (Ann) covers only the first; the second's newest is an older Bob guess.
    g("x", { keys: ["x#0"] }),
    g("x", {
      at: "2026-10-09T00:00:00.000Z",
      keys: ["x#0", "x#1"],
      person: "person:bob",
    }),
  ]);
  expect(s.byGroup).toEqual({
    groups: 1,
    likely: { n: 0, right: 0 },
    right: 0,
    shown: 0,
    sure: { n: 0, right: 0 },
  });
});

test("media and stranger classifications are excluded from person false positives and scored for precision & recall", () => {
  const s = scoreOf([
    g("m1", { answer: "not_relevant", confidence: "sure", person: "media" }),
    g("m2", { answer: "person:ann", confidence: "likely", person: "media" }),
    g("s1", { answer: "unknown", confidence: "sure", person: "stranger" }),
    g("s2", { answer: "unknown", confidence: "likely", person: "stranger" }),
  ]);
  expect(s.notRelevant).toEqual({ guessed: 0, likely: 0, sure: 0, voices: 1 });
  expect(s.strangers).toEqual({ likely: 0, sure: 0, voices: 2 });
  expect(s.media).toEqual({
    predicted: 2,
    right: 1,
    surePredicted: 1,
    sureRight: 1,
  });
  expect(s.stranger).toEqual({
    predicted: 2,
    right: 2,
    surePredicted: 1,
    sureRight: 1,
  });
  const report = reportOf(s).join("\n");
  expect(report).toContain(
    "media classification: 1/2 precision (sure: 1/1), 1/1 recall vs not_relevant"
  );
  expect(report).toContain(
    'stranger classification: 2/2 precision (sure: 1/1), 2/2 recall vs "A stranger"'
  );
});

test("sure is also given without the person most often right, and his own voices apart: named someone else at sure is a miss of its own", () => {
  const s = scoreOf([
    g("a"),
    g("b"),
    g("c", { answer: "person:bob", part: 2, person: "person:bob" }),
    g("d", { answer: "person:cleo", part: 3, person: "person:bob" }),
    g("e", { answer: "me", person: "me" }),
    g("f", { answer: "me", person: "person:bob" }),
  ]);
  expect(s.beyondMost).toEqual({
    n: 3,
    parts: 3,
    people: 2,
    per100: 66.7,
    wrong: 2,
  });
  // Someone else's voice taken for that person at sure is a miss it keeps.
  expect(
    scoreOf([g("a"), g("b"), g("c", { answer: "person:bob" })]).beyondMost
  ).toMatchObject({ n: 1, wrong: 1 });
  expect(s.own).toEqual({ asOther: 1, asOtherSure: 1, right: 1, voices: 2 });
  expect(s.meGuesses).toBe(0);
});

test("a trial is read by halves: a line is on an odd or an even day by its first turn", () => {
  const key = "job:0@2026-10-09T10:00:00.000Z person:me";
  expect(isOnDays(key, "odd")).toBe(true);
  expect(isOnDays(key, "even")).toBe(false);
  expect(isOnDays(key)).toBe(true);
});

test("a trial checked by the sound hides everyone the sound named but him, and what the sound says of them; his own answers stay", () => {
  const row = (speakerLabel: string, personId: string | null, more = {}) => ({
    basis: null,
    jobId: "j",
    likeness: [{ personId: "p1", score: 0.9 }],
    mixed: false,
    personId,
    speakerLabel,
    status: personId === null ? null : "person",
    ...more,
  });
  const { hidden, rows } = hideBySound(new Set(["p-me"]))([
    row("a", "p1", { basis: "recognized" }),
    row("b", "p2"),
    row("c", "p-me"),
    row("d", "p1", { basis: "owner" }),
    row("e", "p1", { mixed: true }),
    row("f", null),
  ]);
  expect([...hidden]).toEqual(["j a", "j b"]);
  expect(rows.map((r) => [r.personId, r.likeness.length])).toEqual([
    [null, 0],
    [null, 0],
    ["p-me", 1],
    ["p1", 1],
    ["p1", 1],
    [null, 1],
  ]);
});

test("a trial takes the newest few parts of each person, so one frequent person never fills it", () => {
  const item = (day: number, ...labels: string[]) => ({
    at: `2026-10-0${day}T10:00:00.000Z`,
    labels,
  });
  const items = [
    item(1, "bob"),
    item(2, "ana"),
    item(3, "ana"),
    item(4, "ana"),
    item(5),
  ];
  expect(spread(items, 2)).toEqual([
    item(4, "ana"),
    item(3, "ana"),
    item(1, "bob"),
  ]);
});
