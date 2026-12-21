import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { storedCardVersionNow } from "../../test-data/card-version";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";
import { afterAnswer } from "./answer-undo";

// What his pick of an `adds` option and his mark on a card write: made-up ids throughout.
let listed: ReturnType<typeof spyOn>;
beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  listed = spyOn(
    await import("../../memory/owner-requests/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(async () =>
    agentQuestionsNow()
      .filter((d) => d.state === "open")
      .map(
        (d) =>
          ({
            about: [],
            cardVersion: storedCardVersionNow(d.id),
            deadline: d.deadline,
            group: "agent question",
            matter: null,
            pushId: "",
            ref: d.id,
          }) as never
      )
  );
});
afterEach(() => listed.mockRestore());
afterAll(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

const call = (ref: string, options: string[], answerKey: string) =>
  answerWithResult(
    ref,
    { cardVersion: storedCardVersionNow(ref), options },
    {
      answerKey,
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );

/** A card whose one option does something beyond his answer (`adds`): the proof holds its outcome line. */
const doing = (flag: "adds", need: object) =>
  submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    needs: [need as never],
    onSilence: null,
    options: [
      { id: "go", label: "Do it", [flag]: true },
      { id: "no", label: "Not now" },
    ],
    question: "Do it?",
    title: "Made-up ask",
  });

test("his `adds` pick writes the event once: the proof holds the added line", async () => {
  setSettings({
    appointmentsCalendar: { account: "me@example.com", calendar: "Life" },
  });
  const add = spyOn(
    await import("./owner-request-event-calendar"),
    "addEventByHisWord"
  ).mockResolvedValue({
    account: "me@example.com",
    calendar: "Life",
    eventId: "evt_made_up",
    popupsConfirmed: true,
  });
  const { id } = await doing("adds", {
    end: new Date(Date.now() + 3 * DAY + 3_600_000).toISOString(),
    kind: "event",
    reminders: [60],
    start: new Date(Date.now() + 3 * DAY).toISOString(),
    title: "Dive course",
  });
  const r = await call(id, ["go"], "tap-add");
  add.mockRestore();
  setSettings({ appointmentsCalendar: null });
  expect(JSON.stringify(r.done)).toContain('"kind":"added"');
  expectWire("answer_request_for_owner_added", r, true);
});

test("his mark on an answered card is one rated line", async () => {
  const { id } = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    onSilence: null,
    options: [
      { id: "go", label: "Do it" },
      { id: "no", label: "Not now" },
    ],
    question: "Do it?",
    title: "Made-up ask",
  });
  await call(id, ["no"], "tap-rate");
  const r = await afterAnswer(id, { rate: "good" });
  expect((r.done as unknown[]).at(-1)).toMatchObject({
    kind: "rated",
    mark: "good",
  });
  expectWire("answer_request_for_owner_rated", r, true);
});
