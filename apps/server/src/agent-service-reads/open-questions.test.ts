import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { SCHEMA } from "./agent-service-schema";
import {
  answeredNamesOf,
  isQuestionAskKey,
  openQuestionsOf,
  questionAskKeyOf,
} from "./open-questions";
import { THREAD_PAGE } from "./thread-reads";

// Made-up questions throughout.

const NONE = new Set<string>();
const fence = (body: unknown) =>
  `\`\`\`life:question\n${JSON.stringify(body)}\n\`\`\`\n`;
const threadOf = (
  ...entries: {
    answer?: string;
    at?: string;
    id: number;
    key?: string;
    words?: string;
  }[]
) => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  for (const e of entries) {
    db.run(
      "insert into thread_entry (id, ask_key, asked_at, words, answer, answered_at) values (?, ?, ?, ?, ?, '2026-12-24T09:00:05Z')",
      [
        e.id,
        e.key ?? null,
        e.at ?? "2026-12-24T09:00:00Z",
        e.words ?? "Plan Saturday",
        e.answer ?? "Noted.",
      ]
    );
  }
  return db;
};
const openIn = (...entries: Parameters<typeof threadOf>) =>
  openQuestionsOf(threadOf(...entries), NONE).map((q) => q.entry);
const TRAIN = {
  answer: `Two ways there.\n\nTrain or car?\n\n${fence({ answers: ["Train", "Car"], recommended: "Train" })}`,
  id: 5,
};

test("a question stays open while the conversation goes on, whatever else he says, words that match an answer included", () => {
  const db = threadOf(TRAIN, { id: 6 }, { id: 7, words: "Train" });
  expect(openQuestionsOf(db, NONE)).toEqual([
    {
      answers: ["Train", "Car"],
      asked: "Two ways there.\n\nTrain or car?",
      entry: 5,
    },
  ]);
});

test("his tap answers its own question and no other, an older one's included", () => {
  const later = { ...TRAIN, id: 8 };
  expect(openIn(TRAIN, later, { id: 9, key: questionAskKeyOf(5) })).toEqual([
    8,
  ]);
  // His phone finds no entry by a key it can't name: a UUID, and never one of a random ask.
  expect(questionAskKeyOf(812)).toBe("00000000-0000-4000-8000-000000000812");
  expect(isQuestionAskKey(questionAskKeyOf(812))).toBe(true);
  // A tap asked again has a key of its own, no entry's.
  expect(isQuestionAskKey("00000000-0000-4000-8000-f0123456789a")).toBe(true);
  expect(isQuestionAskKey(crypto.randomUUID())).toBe(false);
  expect(isQuestionAskKey(null)).toBe(false);
  // Changing his answer is one more reply to the same entry.
  expect(questionAskKeyOf(5, 11)).toBe("00000000-000b-4000-8000-000000000005");
  expect(isQuestionAskKey(questionAskKeyOf(5, 11))).toBe(true);
  expect(openIn(TRAIN, { id: 6, key: questionAskKeyOf(5, 1) })).toEqual([]);
});

test("one answer asks once: its first question is the one the phone draws and a tap answers", () => {
  const answer = `${TRAIN.answer}\nWhen?\n\n${fence({ answers: ["9:00", "11:00"] })}`;
  expect(
    openQuestionsOf(threadOf({ answer, id: 5 }), NONE).map((q) => q.answers)
  ).toEqual([["Train", "Car"]]);
  const settles = [{ entry: 4 }];
  expect(
    openIn(
      { ...TRAIN, id: 4 },
      { answer: `${fence({ settles })}\n${TRAIN.answer}`, id: 5 }
    )
  ).toEqual([5]);
});

test("a later answer settles it, alone or with a question that replaces it; one can't settle itself or a newer one", () => {
  const settles = [{ entry: 5, how: "You bought the ticket" }];
  expect(openIn(TRAIN, { answer: fence({ settles }), id: 6 })).toEqual([]);
  expect(
    openIn(TRAIN, {
      answer: fence({ answers: ["9:00", "11:00"], settles }),
      id: 6,
    })
  ).toEqual([6]);
  expect(openIn({ answer: fence({ settles }), id: 4 }, TRAIN)).toEqual([5]);
});

test("none he deleted, none from before questions stayed tappable, none from a fence that is no question; age ends none", () => {
  const db = threadOf(TRAIN);
  expect(openQuestionsOf(db, new Set(["thread:5"]))).toEqual([]);
  db.run("update thread_entry set deleted_at = '2026-12-02T09:00:00Z'");
  expect(openQuestionsOf(db, NONE)).toEqual([]);
  const many = Array.from({ length: 3 * THREAD_PAGE }, (_, i) => ({
    at: "2027-02-01T09:00:00Z",
    id: 6 + i,
  }));
  expect(openIn(TRAIN, ...many)).toEqual([5]);
  expect(openIn({ ...TRAIN, at: "2026-12-16T09:00:00Z" })).toEqual([]);
  expect(openIn({ answer: fence({ answers: ["Only one"] }), id: 5 })).toEqual(
    []
  );
});

const TRIP = {
  answer: `Two quick questions.\n\n${fence({
    questions: [
      {
        answers: [
          { answer: "16:40", why: "Arrives 19:05." },
          { answer: "18:40" },
        ],
        name: "Train",
        question: "Which train?",
      },
      {
        answers: [{ answer: "By the river" }, { answer: "By the beach" }],
        name: "Hotel",
        question: "Where to sleep?",
      },
    ],
  })}`,
  id: 5,
};

test("of several questions, each goes with its own line of a reply or its own settling, by name", () => {
  const namesIn = (...rest: Parameters<typeof threadOf>) =>
    openQuestionsOf(threadOf(TRIP, ...rest), NONE).map((q) => q.name);
  const reply = (id: number, words: string, nth = 0) => ({
    id,
    key: questionAskKeyOf(5, nth),
    words,
  });
  expect(openQuestionsOf(threadOf(TRIP), NONE)).toEqual([
    {
      answers: ["16:40", "18:40"],
      asked: "Which train?",
      entry: 5,
      name: "Train",
    },
    {
      answers: ["By the river", "By the beach"],
      asked: "Where to sleep?",
      entry: 5,
      name: "Hotel",
    },
  ]);
  expect(namesIn(reply(6, "Train: 16:40"))).toEqual(["Hotel"]);
  expect(
    namesIn(reply(6, "Train: 16:40"), reply(7, "Train: 18:40", 1))
  ).toEqual(["Hotel"]);
  expect(namesIn(reply(6, "Train: 16:40\nHotel: At my cousin's"))).toEqual([]);
  expect(namesIn({ id: 6, words: "Train: 16:40" })).toEqual(["Train", "Hotel"]);
  const settles = [{ entry: 5, name: "hotel" }];
  expect(namesIn({ answer: fence({ settles }), id: 6 })).toEqual(["Train"]);
  expect(
    namesIn({ answer: fence({ settles: [{ entry: 5 }] }), id: 6 })
  ).toEqual([]);
  expect(answeredNamesOf("Hotel: Train: maybe", ["Train", "Hotel"])).toEqual([
    "Hotel",
  ]);
});
