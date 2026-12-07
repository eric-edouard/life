import { beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { DAY } from "../../core/clock";
import { DECISIONS } from "./agent-question-lines";
import { askerStateOf, settledBetween } from "./agent-question-state";
import {
  agentQuestionsNow,
  answerAgentQuestion,
  requestDecision,
} from "./agent-questions";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ask = (over = {}) => ({
  context: "Kit's quote came in at 400 euros.",
  deadline: later(2 * DAY).toISOString(),
  links: ["https://example.com/session/1"],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Book Kit" },
    { id: "wait", label: "Wait" },
  ],
  question: "Book Kit to fix the boiler?",
  title: "Fix the boiler",
  ...over,
});
const cardAt = (id: string, at: Date) =>
  agentQuestionsNow(at).find((d) => d.id === id);

beforeEach(() => rmSync(DECISIONS, { force: true }));

// Regression card-past-deadline (7 Dec 2026): two cards he opened showed only "Out of date" once their deadline passed,
// with nothing he could do. Past its deadline a card stays open for him (its asker alone takes its silence, then hears his
// later answer), until a newer card on its matter, subject or chat takes its place; then his answer is refused with its id.
test("card-past-deadline: past its deadline a card stays his; its asker hears the lapse, then his answer", async () => {
  const { id } = await requestDecision("planner", ask(), NOW);
  const past = cardAt(id, later(3 * DAY));
  expect(past?.state).toBe("open");
  expect(past && askerStateOf(past, later(3 * DAY))).toBe("lapsed");
  expect(
    settledBetween(agentQuestionsNow(later(3 * DAY)), NOW, later(3 * DAY)).map(
      (d) => d.id
    )
  ).toEqual([id]);

  // A card on another subject, with no subject of its own either, takes no one's place.
  await requestDecision(
    "planner",
    ask({ title: "Renew the lease" }),
    later(DAY)
  );
  expect(cardAt(id, later(3 * DAY))?.supersededBy).toBeUndefined();

  await answerAgentQuestion(id, ["yes"], undefined, { now: later(3 * DAY) });
  const answered = agentQuestionsNow(later(4 * DAY));
  expect(answered.find((d) => d.id === id)?.state).toBe("answered");
  expect(
    settledBetween(answered, later(3 * DAY), later(4 * DAY)).map((d) => d.id)
  ).toEqual([id]);
});

test("card-past-deadline: a newer card on its subject takes its place", async () => {
  const old = await requestDecision(
    "planner",
    ask({ subject: "project:home" }),
    NOW
  );
  const newer = await requestDecision(
    "planner",
    ask({
      changed: ["deadline"],
      deadline: later(8 * DAY).toISOString(),
      subject: "project:home",
    }),
    later(6 * DAY)
  );
  expect(cardAt(old.id, later(6 * DAY))).toMatchObject({
    state: "lapsed",
    supersededBy: newer.id,
  });
  await expect(
    answerAgentQuestion(old.id, ["yes"], undefined, { now: later(6 * DAY) })
  ).rejects.toThrow(`replaced by ${newer.id}`);
});
