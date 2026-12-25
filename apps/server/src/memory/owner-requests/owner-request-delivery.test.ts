import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { DAY, HOUR } from "../../core/clock";
import { seedMatterEvents } from "../../test-data/test-matters";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import {
  rateOffersOf,
  rateSubmittedRequest,
  withdrawAnswer,
} from "./owner-request-after-answer";
import { deliveryOf, FACE_ID_INLINE } from "./owner-request-delivery";
import { recordDelivered } from "./record-delivered";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

// Made-up cards throughout.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const card = (over = {}) =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day for the plumber",
      context: "A made-up reason to ask.",
      deadline: later(2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: "Which day suits you?",
      recommended: "tue",
      title: "Book the plumber",
      ...over,
    },
    NOW
  );
const stateOf = (id: string, at = NOW) =>
  agentQuestionsNow(at).find((d) => d.id === id)?.state;

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("an agent's card not gated yet is pending yet open; a hold delays only its push, never the card; sent back it is in no list; delivered, open", async () => {
  const { id } = await card();
  const read = () => {
    const d = agentQuestionsNow(NOW).find((x) => x.id === id);
    if (!d) {
      throw new Error("no card");
    }
    return d;
  };
  expect(deliveryOf(read(), NOW)).toEqual({ state: "pending" });
  // Ungated 10 minutes on (the agent service off, its tick failing): in the open requests all the same, its push still the gate's
  // to decide (case ungated-card-pushes: never pushed before the gate read it). A card the gate never reads keeps its push.
  expect(deliveryOf(read(), later(10 * 60_000))).toEqual({
    state: "pending",
    visibleInLife: true,
  });
  expect(
    deliveryOf({ at: NOW.toISOString(), delivered: undefined }, NOW)
  ).toEqual({ state: "delivered" });
  expect(stateOf(id)).toBe("open");
  expect(() => recordDelivered(id, { verdict: "hold" }, NOW)).toThrow(
    "until when"
  );
  recordDelivered(
    id,
    {
      until: later(HOUR).toISOString(),
      verdict: "hold",
    },
    NOW
  );
  expect(deliveryOf(read(), NOW)).toEqual({
    state: "held",
    until: later(HOUR).toISOString(),
    visibleInLife: true,
  });
  expect(stateOf(id)).toBe("open");
  expect(stateOf(id, later(HOUR))).toBe("open");
  // Any hold that ended goes back to the gate (pending), never straight to his phone.
  expect(deliveryOf(read(), later(HOUR))).toEqual({
    state: "pending",
    visibleInLife: true,
  });
  recordDelivered(
    id,
    {
      rules: ["bad moment"],
      until: later(HOUR).toISOString(),
      verdict: "hold",
    },
    NOW
  );
  expect(deliveryOf(read(), later(HOUR))).toEqual({
    state: "pending",
    visibleInLife: true,
  });
  // Read however late (the agent service off, the computer asleep): no push is lost.
  expect(deliveryOf(read(), later(DAY))).toEqual({
    state: "pending",
    visibleInLife: true,
  });
  // The one hold that hides its card: a Face ID check his phone confirms inline.
  recordDelivered(
    id,
    {
      rules: [FACE_ID_INLINE],
      until: later(HOUR).toISOString(),
      verdict: "hold",
    },
    NOW
  );
  expect(stateOf(id)).toBe("held");
  recordDelivered(id, { silent: true, verdict: "deliver" }, NOW);
  expect(deliveryOf(read(), NOW)).toEqual({
    silent: true,
    state: "delivered",
  });
  const { id: back } = await card({ question: "Which day, again?" });
  recordDelivered(
    back,
    { note: "Ask with the dates", verdict: "send_back" },
    NOW
  );
  expect(stateOf(back)).toBe("sent_back");
  // His own card never waits on the gate.
  expect(deliveryOf({ ask: "Pick one", at: NOW.toISOString() }, NOW)).toEqual({
    state: "delivered",
  });
});

test("his Undo voids his answer and opens the card; an answer whose act wrote outside Life is never undone; his mark only on an answered card", async () => {
  const { id } = await card();
  await expect(withdrawAnswer(id)).rejects.toThrow("no answer");
  expect(() => rateSubmittedRequest(id, "good")).toThrow("not answered");
  await answerSubmittedRequest(id, ["tue"], undefined, { now: NOW });
  await withdrawAnswer(id, {}, NOW);
  expect(stateOf(id)).toBe("open");
  await answerSubmittedRequest(id, ["wed"], undefined, {
    now: NOW,
    via: "connector",
  });
  expect(
    agentQuestionsNow(NOW).find((d) => d.id === id)?.answer?.options
  ).toEqual(["wed"]);
  rateSubmittedRequest(id, "good", NOW);
  expect(agentQuestionsNow(NOW).find((d) => d.id === id)?.rated?.mark).toBe(
    "good"
  );
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({ at: NOW.toISOString(), id, kind: "ended", schemaVersion: OWNER_REQUESTS_VERSION })}\n`
  );
  await expect(withdrawAnswer(id)).rejects.toThrow("already ended");
  expect(stateOf(id)).toBe("answered");
});

test("How am I doing? asks once a day, on the first card he answered in the app; a card not offered takes no mark", async () => {
  const first = await card();
  const second = await card();
  const inSession = await card();
  await answerSubmittedRequest(inSession.id, ["tue"], undefined, { now: NOW });
  await answerSubmittedRequest(first.id, ["tue"], undefined, {
    now: later(HOUR),
    via: "connector",
  });
  await answerSubmittedRequest(second.id, ["tue"], undefined, {
    now: later(2 * HOUR),
    via: "connector",
  });
  const offers = rateOffersOf(agentQuestionsNow(NOW));
  expect([...offers.keys()]).toEqual([first.id]);
  expect(() => rateSubmittedRequest(second.id, "bad")).toThrow("did not ask");
  rateSubmittedRequest(first.id, "okay", NOW);
  expect(rateOffersOf(agentQuestionsNow(NOW)).get(first.id)?.mark).toBe("okay");
});

test("his mark on a card asked on a matter is his feedback on it; taking the mark back takes the feedback back", async () => {
  const { readMatterById } = await import("../matters/matter-index-reads");
  const { MATTER_LOG } = await import("../store/memory-paths");
  rmSync(MATTER_LOG, { force: true });
  const at = NOW.toISOString();
  seedMatterEvents([
    {
      at,
      goal: "The boiler works",
      id: "matter_0123456789ab",
      matterKey: "matter_0123456789ab",
      primary: { at, ref: "msg:gmail|c002" },
      title: "Boiler",
    },
  ]);
  try {
    const { id } = await card();
    // Asked on the matter, as the ask's finder would file it.
    writeFileSync(
      OWNER_REQUESTS,
      readFileSync(OWNER_REQUESTS, "utf8").replace(
        `"id":"${id}"`,
        `"id":"${id}","matter":"matter_0123456789ab"`
      )
    );
    await answerSubmittedRequest(id, ["tue"], undefined, {
      now: NOW,
      via: "connector",
    });
    rateSubmittedRequest(id, "bad", NOW);
    expect(readMatterById("matter_0123456789ab")?.feedback).toBe("not_useful");
    rateSubmittedRequest(id, null, NOW);
    expect(
      agentQuestionsNow(NOW).find((d) => d.id === id)?.rated?.mark
    ).toBeNull();
    expect(readMatterById("matter_0123456789ab")?.feedback).toBeNull();
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});
