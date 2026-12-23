import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { SCHEMA } from "./agent-service-schema";
import {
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
  ...entries: { answer?: string; id: number; key?: string; words?: string }[]
) => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  for (const e of entries) {
    db.run(
      "insert into thread_entry (id, ask_key, asked_at, words, answer, answered_at) values (?, ?, '2026-12-01T09:00:00Z', ?, ?, '2026-12-01T09:00:05Z')",
      [e.id, e.key ?? null, e.words ?? "Plan Saturday", e.answer ?? "Noted."]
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
  expect(isQuestionAskKey(crypto.randomUUID())).toBe(false);
  expect(isQuestionAskKey(null)).toBe(false);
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

test("none he deleted, none past the newest page, none from a fence that is no question", () => {
  const db = threadOf(TRAIN);
  expect(openQuestionsOf(db, new Set(["thread:5"]))).toEqual([]);
  db.run("update thread_entry set deleted_at = '2026-12-02T09:00:00Z'");
  expect(openQuestionsOf(db, NONE)).toEqual([]);
  expect(openIn(TRAIN, { id: 5 + THREAD_PAGE - 1 })).toEqual([5]);
  const page = Array.from({ length: THREAD_PAGE }, (_, i) => ({ id: 6 + i }));
  expect(openIn(TRAIN, ...page)).toEqual([]);
  expect(openIn({ answer: fence({ answers: ["Only one"] }), id: 5 })).toEqual(
    []
  );
});
