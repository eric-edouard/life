import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY, HOUR, iso } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  readOpenRequestForOwner,
  readPendingOwnerRequests,
} from "../open-requests/open-requests";
import * as google from "../outputs/google-calendar";
import { answerWithResult } from "./answer-result";
import { afterAnswer } from "./answer-undo";

const primary = { account: "me@example.com", calendar: "primary" };
const other = { account: "other@example.test", calendar: "Life" };
const before = settings().appointmentsCalendar;
const create = mock<google.GoogleCalendar["create"]>((event, _, confirm) => {
  confirm?.({
    end: { dateTime: event.to },
    reminders: { overrides: [{ method: "popup", minutes: 60 }] },
    start: { dateTime: event.from },
  });
  return Promise.resolve("evt_made_up");
});
const removeOwned = mock<google.GoogleCalendar["removeOwned"]>(() =>
  Promise.resolve(null)
);
const baseCalendar = google.googleCalendar("", "");
const openCalendar = () =>
  spyOn(google, "googleCalendar").mockReturnValue({
    ...baseCalendar,
    create,
    removeOwned,
  });
let opened: ReturnType<typeof openCalendar>;
const calendar = () => opened;
const clean = () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
};
beforeEach(() => {
  clean();
  setSettings({ appointmentsCalendar: primary });
  opened = openCalendar();
});
afterEach(() => {
  opened.mockRestore();
  create.mockClear();
  removeOwned.mockClear();
  setSettings({ appointmentsCalendar: before ?? null });
  clean();
});

const tap = {
  answerKey: "tap-add",
  reader: { clientId: "test", kind: "app" as const },
  report: () => undefined,
};
const readAdd = async (id: string) => ({
  cardVersion: (await readOpenRequestForOwner(id)).cardVersion,
  options: ["go"],
});

const askEvent = () => {
  const start = clock().getTime() + 3 * DAY;
  return submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: iso(start - DAY),
    needs: [
      {
        end: iso(start + HOUR),
        kind: "event",
        reminders: [60],
        start: iso(start),
        title: "Dive course",
      },
    ],
    onSilence: null,
    options: [
      { adds: true, id: "go", label: "Do it" },
      { id: "no", label: "Not now" },
    ],
    question: "Do it?",
    title: "Made-up ask",
  });
};

for (const field of ["account", "calendar"] as const) {
  test(`changing the ${field} requires a fresh Add`, async () => {
    const { id } = await askEvent();
    const seen = await readAdd(id);
    const listed = await readPendingOwnerRequests(50, { his: true });
    const target = { ...primary, [field]: other[field] };
    setSettings({ appointmentsCalendar: target });
    await expect(answerWithResult(id, seen, tap)).rejects.toMatchObject({
      kind: "card_moved",
    });
    expect(readSubmittedRequestById(id)?.state).toBe("open");
    expect(calendar()).not.toHaveBeenCalled();

    const fresh = await readAdd(id);
    expect(fresh.cardVersion).not.toBe(seen.cardVersion);
    const page = await readPendingOwnerRequests(50, {
      his: true,
      ifNot: listed.version,
    });
    expect(
      "requestsForOwner" in page &&
        page.requestsForOwner.find((c) => c.ref === id)?.cardVersion
    ).toBe(fresh.cardVersion);
    await answerWithResult(id, fresh, { ...tap, answerKey: "fresh-add" });
    expect(calendar()).toHaveBeenCalledWith(target.calendar, target.account);
    expect(readSubmittedRequestById(id)?.added).toMatchObject(target);
  });

  test(`a blank ${field} cannot authorize an Add`, async () => {
    const { id } = await askEvent();
    setSettings({ appointmentsCalendar: { ...primary, [field]: " " } });
    await expect(
      answerWithResult(id, await readAdd(id), tap)
    ).rejects.toMatchObject({ kind: "not_done" });
    expect(readSubmittedRequestById(id)?.state).toBe("open");
    expect(calendar()).not.toHaveBeenCalled();
  });
}

test("a change after the handler reads the card still blocks recording its answer", async () => {
  const { id } = await askEvent();
  const seen = await readAdd(id);
  await expect(
    answerWithResult(id, seen, {
      ...tap,
      report: ({ plan }) => {
        if (plan !== undefined) setSettings({ appointmentsCalendar: other });
      },
    })
  ).rejects.toMatchObject({ kind: "card_moved" });
  expect(readSubmittedRequestById(id)?.state).toBe("open");
  expect(calendar()).not.toHaveBeenCalled();
});

test("Add stays open when the calendar is off, even on a fresh read, and requires review when it returns", async () => {
  const { id } = await askEvent();
  const seen = await readAdd(id);
  setSettings({ appointmentsCalendar: null });
  await expect(answerWithResult(id, seen, tap)).rejects.toMatchObject({
    kind: "card_moved",
  });
  expect(await readOpenRequestForOwner(id)).toMatchObject({
    needs: [{ kind: "event", missingCalendar: true }],
  });
  const off = await readAdd(id);
  await expect(answerWithResult(id, off, tap)).rejects.toMatchObject({
    kind: "not_done",
  });
  expect(readSubmittedRequestById(id)?.state).toBe("open");

  setSettings({ appointmentsCalendar: other });
  expect(JSON.stringify(await readOpenRequestForOwner(id))).not.toContain(
    '"missingCalendar"'
  );
  await expect(answerWithResult(id, off, tap)).rejects.toMatchObject({
    kind: "card_moved",
  });
  expect(calendar()).not.toHaveBeenCalled();
  await answerWithResult(id, await readAdd(id), tap);
  expect(readSubmittedRequestById(id)?.added).toMatchObject(other);
});

for (const answer of [{ options: ["no"] }, { note: "Move it", options: [] }]) {
  test(`calendar off still accepts a ${answer.note !== undefined ? "note" : "decline"}`, async () => {
    const { id } = await askEvent();
    setSettings({ appointmentsCalendar: null });
    const { cardVersion } = await readOpenRequestForOwner(id);
    await answerWithResult(id, { ...answer, cardVersion }, tap);
    expect(readSubmittedRequestById(id)?.answer).toMatchObject(answer);
    expect(calendar()).not.toHaveBeenCalled();
  });
}

test("Add, its repeated tap and Undo use only the calendar approved before recording", async () => {
  const target = { ...primary, calendar: "Life" };
  setSettings({ appointmentsCalendar: target });
  const { id } = await askEvent();
  const seen = await readAdd(id);
  const later = { ...other, calendar: "work" };
  const r = await answerWithResult(id, seen, {
    ...tap,
    report: ({ step }) => {
      if (step === "recorded") setSettings({ appointmentsCalendar: later });
    },
  });
  expect(settings().appointmentsCalendar).toEqual(later);
  expectWire("answer_request_for_owner_added", r, true);
  expect((await answerWithResult(id, seen, tap)).done).toEqual(r.done);
  expect(create).toHaveBeenCalledTimes(1);

  await afterAnswer(id, { undo: true });
  expect(opened.mock.calls).toEqual([
    [target.calendar, target.account],
    [target.calendar, target.account],
  ]);
  expect(removeOwned).toHaveBeenCalledWith("evt_made_up", {
    lifeDecision: id,
    lifeOutput: "decision",
  });
  expect(readSubmittedRequestById(id)?.state).toBe("open");
});

test("a repeat after a failed Add returns the recorded failure without retrying", async () => {
  const { id } = await askEvent();
  const seen = await readAdd(id);
  create.mockRejectedValueOnce(new Error("offline"));
  const result = await answerWithResult(id, seen, tap);
  expect(readSubmittedRequestById(id)?.added?.error).toBe("offline");
  expect((await answerWithResult(id, seen, tap)).done).toEqual(result.done);
  expect(create).toHaveBeenCalledTimes(1);
});

test("a calendar change leaves a plain card's answer and rating alone", async () => {
  const { id } = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + 2 * DAY),
    onSilence: null,
    options: [
      { id: "go", label: "Do it" },
      { id: "no", label: "Not now" },
    ],
    question: "Do it?",
    title: "Made-up ask",
  });
  const { cardVersion } = await readOpenRequestForOwner(id);
  setSettings({ appointmentsCalendar: null });
  await answerWithResult(
    id,
    { cardVersion, options: ["no"] },
    { ...tap, answerKey: "tap-rate" }
  );
  const r = await afterAnswer(id, { rate: "good" });
  expect(Array.isArray(r.done) ? r.done.at(-1) : undefined).toMatchObject({
    kind: "rated",
    mark: "good",
  });
  expectWire("answer_request_for_owner_rated", r, true);
});
