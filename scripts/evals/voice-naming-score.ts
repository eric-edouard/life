// `bun scripts/evals/voice-naming-score.ts` scores the stored voice guesses (`voice_naming`, `memory/people/voice-guesses.ts`) against
// the voices he answered; `bun scripts/evals/voice-naming-score.ts --hidden --trial <folder> [--from YYYY-MM-DD] [--run]` asks the naming
// again with his answered voices shown as unnamed, into a trial folder outside his data, and scores that (docs/operations.md,
// "Measuring"). Counts only: no name and no line of text is printed. Without `--run` the hidden mode asks nothing: it
// prints how many parts and voices it would ask. `--by-sound` hides who the sound named instead, and checks against that
// (`--most` parts a person, `--unlisted`: those people not offered). `--trial <folder>` alone scores that folder; `--days odd|even` scores one half.

import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { pathInside } from "@life/server/src/core/path-inside";
import { OWNER_DATA_DIR, real } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";
import { spendGuard } from "@life/server/src/host/health/spending";
import { shownClipsOf } from "@life/server/src/memory/needs-owner/voice-owner-requests";
import { readConversationSummaryWork } from "@life/server/src/memory/people/conversation-summaries";
import type { NamingInput } from "@life/server/src/memory/people/naming-evidence";
import { readPeople } from "@life/server/src/memory/people/read-people";
import {
  READS,
  readReplies,
} from "@life/server/src/memory/people/read-replies";
import {
  NON_PERSON,
  voiceGroupConsensusOf,
  voiceGuessesOf,
} from "@life/server/src/memory/people/voice-guesses";
import type { Hiding } from "@life/server/src/memory/people/voice-naming";
import {
  hideAnswered,
  readVoiceNamingWork,
  recordingJobOf,
  voiceNaming,
} from "@life/server/src/memory/people/voice-naming";
import { voicePersonOf } from "@life/server/src/memory/people/who";
import { begin, chunks } from "@life/server/src/memory/runs/run";
import { READ_REPLIES } from "@life/server/src/memory/store/memory-paths";
import { transcripts } from "@life/server/src/memory/units/unit-words";
import { turnRefOf } from "@life/server/src/memory/units/voice-units";
import { llmFor } from "@life/server/src/models/llm";
import { isPromptVersion } from "@life/server/src/models/prompt-parts";
import type { ModelAnalysisResult } from "@life/server/src/records/model-analysis-result";
import type { VoiceRow } from "@life/server/src/voice-server/voice-server-speakers";
import {
  isTurnNamed,
  ownAnswerOf,
  ownerPersonIdsOf,
  readSpeakerVoices,
  speakerTurns,
  voiceKey,
  voiceNamesOf,
} from "@life/server/src/voice-server/voice-server-speakers";
import {
  openStore,
  withStore,
} from "@life/server/src/voice-server/voice-store";
import { parseTurnRef } from "@life/server/src/voice-server/voice-turns";

import { parseScriptArgs } from "../shared/script-cli";

/** One guess on one voice, with what is known of the voice now. `answer`: his person ref, `me` for his own voice, `not_relevant`, `unknown` ("A stranger"), or null when he did not answer the whole voice. */
export interface Guessed {
  answer: string | null;
  /** Why an answered voice is left out: the voice server says its sound mixes people, or he answered it turn by turn (no answer on the voice, each turn named). */
  apart?: "mixed" | "turn";
  at: string;
  confidence: "sure" | "likely" | "weak";
  /** The unnamed turn keys it was made for (`unnamedTurnKey`): a card reads the newest guess of each (`voiceGroupConsensusOf`). */
  keys: string[];
  /** Whether the voice server had a likeness to offer for it. */
  likeness: boolean;
  /** The stored line (one part of a conversation) it was read from. */
  part: number;
  person: string;
  /** The person the voice server named it as by sound (`basis: recognized`), for the doubted names. */
  recognized: string | null;
  voice: string;
  /** The words of its turns in the part. */
  words: number;
}

const LEVELS = ["sure", "likely"] as const;
/** Right in 100 a card's level must hold on his answers (the design of 21 Nov 2026, section 4): likely asks "Is this X?"; sure is the bar before a sure guess could ever start a row ticked (none does: he ticks them himself, 21 Nov 2026). */
const BARS = { likely: 85, sure: 97 } as const;
/** The answers that name no one, scored apart. */
const NO_ONE = new Set(["not_relevant", "unknown"]);
/** A guess that names someone: not `NON_PERSON` (`unknown`/`media`/`stranger`), not `me`, and sure or likely. */
const namesOther = (g: Guessed) =>
  !NON_PERSON.has(g.person) &&
  g.person !== "me" &&
  (g.confidence === "sure" || g.confidence === "likely");
const per100 = (wrong: number, n: number) =>
  n === 0 ? null : Math.round((wrong / n) * 1000) / 10;
const rate = (list: Guessed[], wrongOf: (g: Guessed) => boolean) => {
  const wrong = list.filter(wrongOf).length;
  return { n: list.length, per100: per100(wrong, list.length), wrong };
};

/** The newest guess of each voice: a voice is counted once. */
const newestPerVoice = (list: Guessed[]) => [
  ...list
    .reduce((m, g) => {
      const had = m.get(g.voice);
      return had && had.at > g.at ? m : m.set(g.voice, g);
    }, new Map<string, Guessed>())
    .values(),
];

/**
 * By group, as a voice card would ask (`voice-guesses.ts` `voiceSuggestionOf`): his answered voices of one part with the same answer,
 * a person or no one, as one card; the name it shows is the one person `voiceGroupConsensusOf` names over the newest
 * guess of each turn.
 */
function byGroupOf(kept: Guessed[]) {
  const newest = new Map<string, Guessed>();
  for (const g of kept) {
    for (const k of g.keys) {
      if ((newest.get(k)?.at ?? "") <= g.at) {
        newest.set(k, g);
      }
    }
  }
  const newestValues = [...newest.values()];
  // Each voice in the part of its newest guess.
  const groups = [
    ...Map.groupBy(
      newestPerVoice(kept.filter((g) => g.answer !== null && g.answer !== "")),
      (g) => `${g.part} ${g.answer}`
    ).values(),
  ];
  const shown = groups.flatMap((list) => {
    const voices = list.map((g) => ({
      conversationId: String(g.part),
      voice: g.voice,
    }));
    const consensus = voiceGroupConsensusOf(newestValues, voices);
    return consensus.kind === "person" &&
      consensus.person !== undefined &&
      consensus.person !== "" &&
      consensus.confidence
      ? [
          {
            answer: list[0]?.answer,
            level: consensus.confidence,
            person: consensus.person,
          },
        ]
      : [];
  });
  const at = (level: (typeof LEVELS)[number]) => {
    const list = shown.filter((s) => s.level === level);
    return {
      n: list.length,
      right: list.filter((s) => s.person === s.answer).length,
    };
  };
  return {
    groups: groups.length,
    likely: at("likely"),
    right: shown.filter((s) => s.person === s.answer).length,
    shown: shown.length,
    sure: at("sure"),
  };
}

/**
 * The score, counts only. Over answered voices (a person, whole voice, not mixed, not turn by turn): wrong per 100 at
 * sure and at likely, by voice (each counted once, by its newest guess) and by guess. `me` guesses, voices with no
 * likeness, guesses on voices answered `not_relevant`, the strangers' ("A stranger": how many were guessed a person or me),
 * explicit `media`/`stranger` classification precision & recall, the talking words named right, and the doubted names are apart.
 */
export function scoreOf(all: Guessed[]) {
  const [left, kept] = [
    all.filter((g) => g.apart),
    all.filter((g) => !g.apart),
  ];
  const persons = kept.filter(
    (g) => g.answer !== null && g.answer !== "" && !NO_ONE.has(g.answer)
  );
  const wrong = (g: Guessed) => g.person !== g.answer;
  const byVoice = newestPerVoice(persons);
  const allAnswered = newestPerVoice(
    kept.filter((g) => g.answer !== null && g.answer !== "")
  );
  const levels = (
    list: Guessed[],
    keep: (g: Guessed) => boolean = () => true
  ) => ({
    likely: rate(
      list.filter((g) => namesOther(g) && g.confidence === "likely" && keep(g)),
      wrong
    ),
    sure: rate(
      list.filter((g) => namesOther(g) && g.confidence === "sure" && keep(g)),
      wrong
    ),
  });
  const doubted = newestPerVoice(
    kept.filter((g) => g.recognized !== null && g.recognized !== "")
  );
  const own = byVoice.filter((g) => g.answer === "me");
  const notRelevantVoices = newestPerVoice(
    kept.filter((g) => g.answer === "not_relevant")
  );
  const strangers = newestPerVoice(kept.filter((g) => g.answer === "unknown"));
  const guessedAs = (c: (typeof LEVELS)[number]) =>
    strangers.filter((g) => !NON_PERSON.has(g.person) && g.confidence === c)
      .length;
  const nonPersonScore = (
    label: "media" | "stranger",
    expectedAnswer: "not_relevant" | "unknown"
  ) => {
    const predicted = allAnswered.filter(
      (g) => g.person === label && g.confidence !== "weak"
    );
    const surePredicted = predicted.filter((g) => g.confidence === "sure");
    return {
      predicted: predicted.length,
      right: predicted.filter((g) => g.answer === expectedAnswer).length,
      surePredicted: surePredicted.length,
      sureRight: surePredicted.filter((g) => g.answer === expectedAnswer)
        .length,
    };
  };
  // The person most often right at sure says how easy one voice is, not how good the naming is.
  const sure = byVoice.filter((g) => namesOther(g) && g.confidence === "sure");
  const [most] = [
    ...Map.groupBy(
      sure.filter((g) => !wrong(g)),
      (g) => g.person
    ),
  ].toSorted((a, b) => b[1].length - a[1].length);
  // By the answer alone: someone else's voice taken for that person is a miss and stays in.
  const beyond = sure.filter((g) => g.answer !== most?.[0]);
  return {
    beyondMost: {
      ...rate(beyond, wrong),
      parts: new Set(beyond.map((g) => g.part)).size,
      people: new Set(
        beyond.flatMap((g) => (g.answer === "me" ? [] : [g.answer]))
      ).size,
    },
    byGroup: byGroupOf(kept),
    byGuess: levels(persons),
    byVoice: levels(byVoice),
    doubted: {
      asked: doubted.length,
      sameAsVoice: doubted.filter((g) => g.person === g.recognized).length,
    },
    leftOut: {
      mixed: newestPerVoice(left.filter((g) => g.apart === "mixed")).length,
      turnByTurn: newestPerVoice(left.filter((g) => g.apart === "turn")).length,
    },
    media: nonPersonScore("media", "not_relevant"),
    meGuesses: byVoice.filter(
      (g) => g.person === "me" && g.answer !== "me" && g.confidence !== "weak"
    ).length,
    noLikeness: levels(byVoice, (g) => !g.likeness),
    notRelevant: {
      guessed: notRelevantVoices.filter(namesOther).length,
      likely: notRelevantVoices.filter(
        (g) => namesOther(g) && g.confidence === "likely"
      ).length,
      sure: notRelevantVoices.filter(
        (g) => namesOther(g) && g.confidence === "sure"
      ).length,
      voices: notRelevantVoices.length,
    },
    own: {
      asOther: own.filter(namesOther).length,
      asOtherSure: own.filter((g) => namesOther(g) && g.confidence === "sure")
        .length,
      right: own.filter((g) => g.person === "me").length,
      voices: own.length,
    },
    stranger: nonPersonScore("stranger", "unknown"),
    strangers: {
      likely: guessedAs("likely"),
      sure: guessedAs("sure"),
      voices: strangers.length,
    },
    voices: byVoice.length,
    words: {
      all: byVoice.reduce((n, g) => n + g.words, 0),
      right: byVoice
        .filter((g) => namesOther(g) && !wrong(g))
        .reduce((n, g) => n + g.words, 0),
    },
  };
}

/** The score as the lines it prints: numbers only. */
export function reportOf(s: ReturnType<typeof scoreOf>) {
  const row = (r: { n: number; per100: number | null; wrong: number }) =>
    `${r.wrong} wrong of ${r.n} (${r.per100 ?? "-"} per 100)`;
  const at = (name: string, by: typeof s.byVoice) =>
    LEVELS.map((c) => `${name} ${c}: ${row(by[c])}`);
  return [
    `answered person voices: ${s.voices}`,
    ...at("by voice", s.byVoice),
    `by voice sure, without the person most often right: ${row(s.beyondMost)}, ${s.beyondMost.people} people, ${s.beyondMost.parts} parts`,
    `voices answered as the owner's own: ${s.own.voices}, named the owner: ${s.own.right}, named someone else: ${s.own.asOther} (sure: ${s.own.asOtherSure})`,
    ...at("by guess", s.byGuess),
    `by group: ${s.byGroup.groups} answered groups, a name shown on ${s.byGroup.shown}, his answer on ${s.byGroup.right}`,
    ...LEVELS.map((c) => {
      const { n, right } = s.byGroup[c];
      const per = n === 0 ? null : Math.round((right / n) * 100);
      const holds = per !== null && per >= BARS[c] ? "holds" : "under";
      return `by group ${c}: ${right} right of ${n} (${per ?? "-"} in 100), bar ${BARS[c]}: ${per === null ? "-" : holds}`;
    }),
    ...at("no likeness, by voice", s.noLikeness),
    `me guesses (sure or likely, all wrong on a person he answered): ${s.meGuesses}`,
    `talking words named right: ${s.words.right} of ${s.words.all}`,
    `voices answered not relevant: ${s.notRelevant.voices}, guessed as a person: ${s.notRelevant.guessed} (sure: ${s.notRelevant.sure}, likely: ${s.notRelevant.likely})`,
    `voices answered "A stranger": ${s.strangers.voices}, guessed as a person or me at sure: ${s.strangers.sure}, at likely: ${s.strangers.likely}`,
    `media classification: ${s.media.right}/${s.media.predicted} precision (sure: ${s.media.sureRight}/${s.media.surePredicted}), ${s.media.right}/${s.notRelevant.voices} recall vs not_relevant`,
    `stranger classification: ${s.stranger.right}/${s.stranger.predicted} precision (sure: ${s.stranger.sureRight}/${s.stranger.surePredicted}), ${s.stranger.right}/${s.strangers.voices} recall vs "A stranger"`,
    `doubted names: ${s.doubted.asked}, named again as the same person: ${s.doubted.sameAsVoice}`,
    `left out: ${s.leftOut.mixed} mixed, ${s.leftOut.turnByTurn} answered turn by turn`,
  ];
}

const inside = (path: string, dir: string) => pathInside(dir, path) !== null;

const SEGMENTS = /[\\/]/u;

/**
 * The trial folder, made and checked: never inside his data (it holds replies, and nothing of his is written but by Life).
 * A path with a `..` is refused before anything is resolved (after a link the OS would follow it elsewhere); the folder is
 * made only when its path, as written, is outside his real data; then its real path, links followed, is checked again and,
 * when it is inside, only what this run just made is removed. Returns the real folder.
 */
export function prepareTrial(folder: string, data = OWNER_DATA_DIR) {
  if (folder.split(SEGMENTS).includes("..")) {
    throw new Error("the trial folder has a `..` in its path");
  }
  const refused = new Error(
    "the trial folder must be outside his data (the replies it keeps are not memory)"
  );
  if (inside(resolve(folder), real(data))) {
    throw refused;
  }
  const made = mkdirSync(resolve(folder), { recursive: true });
  const found = realpathSync(resolve(folder));
  if (inside(found, real(data))) {
    if (made !== undefined && made !== "") {
      rmSync(made, { force: true, recursive: true });
    }
    throw refused;
  }
  return found;
}

/** Said last in every score: what the numbers cannot account for. */
export const LIMITS =
  "limits: answers in other conversations still feed who could be there; an answer's date is not known, so 'answered since' means 'answered now'";

/** Whether a line's first turn is on an `odd` or `even` UTC day of the month, for choosing a wording on one half and reading the result on the other; every line without `days`. */
export const isOnDays = (key: string, days?: string) =>
  days === undefined ||
  (Number(turnRefOf(key).split("@")[1]?.slice(8, 10)) % 2 === 1) ===
    (days === "odd");

const WORD = /\S+/gu;

/** Whether a voice is one person's by its sound alone: named, not by his answer, and mixing no one. */
const isBySound = (v: VoiceRow) =>
  v.basis !== "owner" && v.personId !== null && !v.mixed;

/**
 * Hides everyone the sound named but him (`owners`) on the voices asked about, with all the sound says of those voices:
 * the guess is checked against it, for many more people than he answered. Briefs still count turns the sound named.
 */
export const hideBySound =
  (owners: ReadonlySet<string>): Hiding =>
  (rows) => {
    const isHidden = (v: VoiceRow) =>
      isBySound(v) && !owners.has(v.personId ?? "");
    return {
      hidden: new Set(
        rows.filter(isHidden).map((v) => voiceKey(v.jobId, v.speakerLabel))
      ),
      rows: rows.map((v) =>
        isHidden(v)
          ? { ...v, basis: null, likeness: [], personId: null, status: null }
          : v
      ),
    };
  };

/** At most `most` items for each of their labels, newest first: one frequent person never fills a trial. An item counts for all its labels, and stays while any of them has room. */
export function spread<T extends { at: string; labels: readonly string[] }>(
  items: readonly T[],
  most: number
) {
  const had = new Map<string, number>();
  return items
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .filter(({ labels }) => {
      if (!labels.some((l) => (had.get(l) ?? 0) < most)) {
        return false;
      }
      for (const l of labels) {
        had.set(l, (had.get(l) ?? 0) + 1);
      }
      return true;
    });
}

/**
 * Each stored guess of `lines` with what the voice server says of its voice now (`GET /speakers/voices` over the line's span, one
 * read a line). He answered a voice after a guess when it is his answer now: a guess is made only for a voice no one had
 * answered, so an answer there is since (the voice server gives no date). With `isSound` the answer is who the sound
 * named instead (`hideBySound`). A failed read throws.
 */
async function gather(lines: ModelAnalysisResult[], isSound = false) {
  const people = await readPeople();
  let parts = 0;
  const per = [] as {
    g: ReturnType<typeof voiceGuessesOf>[number];
    part: number;
    row?: VoiceRow;
  }[];
  for (const group of chunks(lines, 8)) {
    const rows = await Promise.all(
      group.map((line) => {
        const ats = line.messages.map((k) =>
          Date.parse(turnRefOf(k).split("@")[1] ?? "")
        );
        return readSpeakerVoices(
          new Date(Math.min(...ats)),
          new Date(Math.max(...ats) + 1)
        );
      })
    );
    for (const [i, line] of group.entries()) {
      parts += 1;
      const byVoice = new Map(
        (rows[i] ?? []).map((r) => [voiceKey(r.jobId, r.speakerLabel), r])
      );
      for (const g of voiceGuessesOf(line)) {
        per.push({ g, part: parts, row: byVoice.get(g.voice) });
      }
    }
  }
  const { names, owners, store } = await withStore(
    (s) => ({
      names: voiceNamesOf(speakerTurns(s, new Date(0))),
      owners: ownerPersonIdsOf(s),
      store: new Set(
        per.flatMap(({ g, row }) =>
          row?.basis !== "owner" &&
          row?.basis !== "recognized" &&
          g.keys.some((k) => isTurnNamed(s, turnRefOf(k)))
            ? [g.voice]
            : []
        )
      ),
    }),
    openStore
  );
  const person = (id: string | null) =>
    voicePersonOf(
      people.resolve,
      id,
      id !== null && id !== "" ? names.get(id) : null
    );
  const recognizedOf = (row?: VoiceRow) => {
    const ref = row?.basis === "recognized" ? person(row.personId) : null;
    return ref !== null && ref !== "" ? people.refOf(ref) : null;
  };
  const unplaced = new Set<string>();
  const answerOf = (row?: VoiceRow) => {
    if (isSound) {
      return row && isBySound(row) && !owners.has(row.personId ?? "")
        ? person(row.personId)
        : null;
    }
    const own = ownAnswerOf(row);
    if (own?.kind === "person") {
      return owners.has(own.personId) ? "me" : person(own.personId);
    }
    return own?.kind === "not_relevant" || own?.kind === "unknown"
      ? own.kind
      : null;
  };
  const jobs = [
    ...new Set(
      per.flatMap(({ g, row }) => {
        const answer = answerOf(row);
        return answer !== null && answer !== ""
          ? g.keys.map((k) => parseTurnRef(turnRefOf(k))?.jobId ?? "")
          : [];
      })
    ),
  ];
  const words = await transcripts(jobs.map((jobId) => ({ jobId })));
  const guessed = per.map(({ g, part, row }) => {
    const answer = answerOf(row);
    if (
      (answer === null || answer === "") &&
      ownAnswerOf(row)?.kind === "person"
    ) {
      unplaced.add(g.voice);
    }
    let apart: Guessed["apart"];
    if (row?.mixed === true) {
      apart = "mixed";
    } else if (!isSound && store.has(g.voice)) {
      apart = "turn";
    }
    return {
      answer:
        answer === null || answer === "me" || NO_ONE.has(answer)
          ? answer
          : people.refOf(answer),
      ...(apart ? { apart } : {}),
      at: g.at,
      confidence: g.confidence,
      keys: g.keys,
      likeness: (row?.likeness.length ?? 0) > 0,
      part,
      person:
        g.person === "me" || NON_PERSON.has(g.person)
          ? g.person
          : people.refOf(g.person),
      recognized: recognizedOf(row),
      voice: g.voice,
      words: g.keys.reduce((n, k) => {
        const t = parseTurnRef(turnRefOf(k));
        return (
          n +
          (t
            ? (words.get(t.jobId)?.[t.turnIndex]?.text.match(WORD)?.length ?? 0)
            : 0)
        );
      }, 0),
    };
  });
  return { guessed, unplaced: unplaced.size };
}

const isNamingInput = (v: unknown): v is NamingInput =>
  isObject(v) && Array.isArray(v.people) && Array.isArray(v.voices);

/** What one call of the naming shows. */
const inputOf = (a: { call: { input: unknown } }): NamingInput => {
  if (!isNamingInput(a.call.input)) {
    throw new TypeError("Invalid voice naming input");
  }
  return a.call.input;
};

/** The parts of each person a sound trial asks, unless told otherwise (`--most`). */
const SOUND_MOST = 15;

/**
 * The calls of a trial checked by the sound (`hideBySound`), at most `most` for each person. `isUnlisted`: whoever is
 * hidden is not offered either, so any person named there is wrong. Messages, calls and briefs still name them.
 */
async function readSoundTrial(
  read: (hiding: Hiding) => ReturnType<typeof readVoiceNamingWork>,
  people: Awaited<ReturnType<typeof readPeople>>,
  { isUnlisted, most }: { isUnlisted: boolean; most: number }
) {
  const { names, owners } = await withStore(
    (s) => ({
      names: voiceNamesOf(speakerTurns(s, new Date(0))),
      owners: ownerPersonIdsOf(s),
    }),
    openStore
  );
  const hide = hideBySound(owners);
  const byJob = new Map<string, Set<string>>();
  const { asked } = await read((rows) => {
    const done = hide(rows);
    for (const v of rows) {
      const ref = voicePersonOf(
        people.resolve,
        v.personId,
        names.get(v.personId ?? "")
      );
      if (
        typeof ref === "string" &&
        done.hidden.has(voiceKey(v.jobId, v.speakerLabel))
      ) {
        byJob.set(v.jobId, (byJob.get(v.jobId) ?? new Set()).add(ref));
      }
    }
    return done;
  });
  const chosen = spread(
    asked.map((a) => ({
      a,
      at: a.at,
      labels: [
        ...new Set(
          a.call.keys.flatMap((k) => [...(byJob.get(recordingJobOf(k)) ?? [])])
        ),
      ],
    })),
    most
  );
  if (isUnlisted) {
    for (const { a, labels } of chosen) {
      const input = inputOf(a);
      input.people = input.people.filter((p) => !labels.includes(p.ref));
    }
  }
  return {
    asked: chosen.map(({ a }) => a),
    counts: { calls: chosen.length, parts: chosen.length },
  };
}

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      "by-sound": { type: "boolean" },
      days: { type: "string" },
      from: { type: "string" },
      hidden: { type: "boolean" },
      most: { type: "string" },
      run: { type: "boolean" },
      trial: { type: "string" },
      unlisted: { type: "boolean" },
    },
  });
  if (values.days !== undefined && !["odd", "even"].includes(values.days)) {
    throw new Error("--days is odd or even");
  }
  let where =
    values.trial === undefined ? READ_REPLIES : prepareTrial(values.trial);
  if (values.hidden === true) {
    if (values.trial === undefined || values.trial === "") {
      throw new Error(
        "usage: bun scripts/evals/voice-naming-score.ts [--hidden --trial <folder> [--from YYYY-MM-DD] [--run]]"
      );
    }
    where = prepareTrial(values.trial);
    const people = await readPeople();
    const read = async (hiding: Hiding) =>
      await readVoiceNamingWork(
        await readConversationSummaryWork(clock(), people, {
          from: values.from,
        }),
        people,
        { hiding, shownClipsOf },
        where,
        openStore
      );
    const work =
      values["by-sound"] === true
        ? await readSoundTrial(read, people, {
            isUnlisted: values.unlisted ?? false,
            most: Number(values.most ?? SOUND_MOST),
          })
        : await read(hideAnswered);
    const voices = work.asked.reduce((n, a) => n + inputOf(a).voices.length, 0);
    process.stdout.write(
      Bun.inspect.table([
        { calls: work.counts.calls, parts: work.counts.parts, voices },
      ])
    );
    if (values.run === true) {
      // The trial's own step name, apart from the night's in Life's run log, and the pilot's guard on the Codex reserve.
      await spendGuard(llmFor("main").engine);
      const step = await begin("voice-naming-trial", "main", {
        prompts: [READS.voice_naming.prompt],
      });
      process.stdout.write(
        Bun.inspect.table([
          await voiceNaming(work, Number.POSITIVE_INFINITY, where, step),
        ])
      );
    } else {
      process.exit(0);
    }
  }
  const lines = readReplies(where)
    .flat()
    .filter(
      (l) =>
        l.read === "voice_naming" &&
        isOnDays(l.messages[0] ?? "", values.days) &&
        isPromptVersion(l.madeBy.prompt, READS.voice_naming.prompt)
    );
  const { guessed, unplaced } = await gather(lines, values["by-sound"]);
  process.stdout.write(
    `${[
      ...reportOf(scoreOf(guessed)),
      `answered voices whose voice person Life cannot place: ${unplaced}`,
      LIMITS,
    ].join("\n")}\n`
  );
}
