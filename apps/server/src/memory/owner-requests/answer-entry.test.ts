import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { refusalKindOf } from "../../core/refused";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { agentQuestionVersionOf } from "../needs-owner/submitted-request-summary";
import { STALE_OWNER_REQUEST } from "./owner-request-version";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { readAll } from "./submitted-request-state";

const fail = (): never => {
  throw new Error("no card");
};

// The answer entry (`answerSubmittedRequest`) checks the card's version his answer names against the card as shown,
// before any write, and every refusal of a card's answer carries its kind (`life/refusal`), its words unchanged.

const NOW = new Date("2026-11-18T09:00:00.000Z");

const submitRequestForOwner = () =>
  submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(NOW.getTime() + DAY).toISOString(),
      links: [],
      onSilence: "wait",
      options: [
        { id: "yes", label: "Book it" },
        { id: "wait", label: "Wait" },
      ],
      question: "Book the plumber?",
      title: "Plumber",
    },
    NOW
  );

const refusalOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => ({
      kind: refusalKindOf(e),
      message: e instanceof Error ? e.message : String(e),
    })
  );

beforeEach(() => {
  setSystemTime(NOW);
  rmSync(OWNER_REQUESTS, { force: true });
});
afterEach(() => setSystemTime());

test("answer-entry-refuses-moved-card: a version that is not the shown card's is refused before anything is written", async () => {
  const { id } = await submitRequestForOwner();
  const before = readFileSync(OWNER_REQUESTS, "utf8");
  expect(
    await refusalOf(
      answerSubmittedRequest(id, ["yes"], undefined, {
        now: NOW,
        version: { named: "0000000000000000", shown: "1111111111111111" },
      })
    )
  ).toEqual({ kind: "card_moved", message: STALE_OWNER_REQUEST });
  // No version named at all: the same refusal.
  expect(
    await refusalOf(
      answerSubmittedRequest(id, ["yes"], undefined, {
        now: NOW,
        version: { shown: "1111111111111111" },
      })
    )
  ).toEqual({ kind: "card_moved", message: STALE_OWNER_REQUEST });
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(before);
  // A version the shown card claims but the stored card no longer has: refused in the answer's own turn.
  expect(
    await refusalOf(
      answerSubmittedRequest(id, ["yes"], undefined, {
        now: NOW,
        version: { named: "1111111111111111", shown: "1111111111111111" },
      })
    )
  ).toEqual({ kind: "card_moved", message: STALE_OWNER_REQUEST });
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(before);
  // The version he saw, the card's own: answered.
  const shown = agentQuestionVersionOf(readAll().get(id) ?? fail());
  await answerSubmittedRequest(id, ["yes"], undefined, {
    now: NOW,
    version: { named: shown, shown },
  });
});

test("answer-refusal-kind-typed: a card no longer open is refused with its kind, its words as before", async () => {
  const { id } = await submitRequestForOwner();
  await answerSubmittedRequest(id, ["yes"], undefined, { now: NOW });
  const again = await refusalOf(
    answerSubmittedRequest(id, ["wait"], undefined, { now: NOW })
  );
  expect(again?.kind).toBe("no_longer_open");
  expect(again?.message).toStartWith(`Not done: ${id} is answered (`);
});
