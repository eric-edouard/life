import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import {
  readAppointmentEvents,
  readStoredAppointments,
} from "../../memory/appointments/appointments";
import { readArrivalAppointments } from "../../memory/appointments/arrival-appointments";
import * as facts from "../../memory/index/memory-reads";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import type { Appointment } from "../../records/appointment";
import { Correction } from "../../records/correction";
import { Observation } from "../../records/observation";
import {
  ARRIVAL_AT,
  agreed,
  events,
  NOW,
  useAppointmentCalendar as withFakeCalendar,
  writeNightAppointments,
} from "../../test-data/appointments-calendar-test-harness";
import { syncAppointments } from "./appointments-calendar";

// regression case: appointment-event-goes-with-deleted-words (#4820, his decision of 24 Dec 2026). Made-up people and
// lines throughout.

withFakeCalendar();

const FIRST = "obs_000000000001";
const SECOND = "obs_000000000002";

let observations: { mockRestore: () => void };

beforeEach(() => {
  observations = spyOn(facts, "readObservationsForRefs").mockImplementation(
    ({ ids }) =>
      ids.map((id) =>
        Observation.parse({
          area: null,
          at: ARRIVAL_AT,
          confidence: 1,
          date: "2031-03-10",
          id,
          importance: 1,
          madeBy: {
            engine: "codex",
            model: "m",
            prompt: "p",
            run: "r",
            unitHash: "h",
          },
          modality: "plan",
          quote: "see you then",
          schemaVersion: 1,
          source: { channel: "whatsapp", ref: id === FIRST ? "m1" : "m2" },
          speaker: "person:me",
          subjects: [],
          text: "A session",
          type: "promise",
          tz: "Europe/Paris",
          unit: "unit_0000000000aa",
          validFrom: null,
          validTo: null,
          when: "2031-03-12",
        })
      )
  );
});
afterEach(() => {
  observations.mockRestore();
  rmSync(CORRECTIONS, { force: true });
});

const forget = (...ids: string[]) =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: NOW.toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ids.map((id) => `msg:whatsapp|${id}`),
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

/** An agreed line's event, in his calendar. */
async function writeAgreed(keys = ["whatsapp|m1"]) {
  agreed("2031-03-12 10:00", keys);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);
}

const written = () => [...events.values()][0];

test("the event of a deleted line goes, once, and its title is read no more", async () => {
  await writeAgreed();
  forget("m1");
  expect(readArrivalAppointments(NOW)).toEqual([]);

  expect(await syncAppointments(NOW)).toMatchObject({ removed: 1 });
  expect(events.size).toBe(0);
  expect(lastOp()).toBe("removed");

  expect(await syncAppointments(NOW)).toMatchObject({
    created: 0,
    removed: 0,
    updated: 0,
  });
  expect(events.size).toBe(0);
});

test("an event he edited stays as he left it", async () => {
  await writeAgreed();
  const event = written();
  if (!event) {
    throw new Error("no event");
  }
  event.summary = "Coffee, moved to the park";
  forget("m1");

  await syncAppointments(NOW);
  expect(written()?.summary).toBe("Coffee, moved to the park");
});

test("an event that isn't Life's stays", async () => {
  await writeAgreed();
  const event = written();
  if (!event) {
    throw new Error("no event");
  }
  event.props = {};
  forget("m1");

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

/** Another agreed read of the same meeting, from another day's unit. */
const agreedElsewhere = (key: string) =>
  agreed(
    "2031-03-12 10:00",
    [key],
    ARRIVAL_AT,
    null,
    "2031-03-12 11:00",
    "unit_0000000000bb"
  );

const forgetUnit = () =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: NOW.toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["unit_0000000000aa"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

test("a whole day deleted takes its agreed event", async () => {
  await writeAgreed();
  forgetUnit();

  await syncAppointments(NOW);
  expect(events.size).toBe(0);
});

test("a whole day deleted leaves an event another day's read of the meeting holds", async () => {
  await writeAgreed();
  agreedElsewhere("whatsapp|m2");
  forgetUnit();

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

test.each<[string, Record<string, unknown>]>([
  ["set to private", { visibility: "private" }],
  ["closed to guests' invites", { guestsCanInviteOthers: false }],
])("an event he %s stays", async (_, changed) => {
  await writeAgreed();
  const event = written();
  if (!event) {
    throw new Error("no event");
  }
  event.changed = changed;
  forget("m1");

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

test("an event he confirmed stays", async () => {
  await writeAgreed();
  const event = written();
  if (!event) {
    throw new Error("no event");
  }
  event.props.lifeConfirmed = "yes";
  await syncAppointments(NOW);
  forget("m1");

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

const lastOp = () => [...readAppointmentEvents().byAppointment.values()][0]?.op;

test("an agreed line's event stays until every message it was read from is gone", async () => {
  await writeAgreed(["whatsapp|m1", "whatsapp|m2"]);
  forget("m1");
  await syncAppointments(NOW);
  expect(events.size).toBe(1);

  forget("m2");
  await syncAppointments(NOW);
  expect(events.size).toBe(0);
});

test("another read of the meeting keeps its event, past the window too", async () => {
  await writeAgreed();
  agreed("2031-03-12 10:00", ["whatsapp|m2"]);
  forget("m1");

  await syncAppointments(new Date("2031-04-30T09:00:00Z"));
  expect(events.size).toBe(1);
});

test("a time he moved, taken up by the sync, keeps the event", async () => {
  await writeAgreed();
  const event = written();
  if (!event) {
    throw new Error("no event");
  }
  event.from = "2031-03-12T14:00:00.000Z";
  event.to = "2031-03-12T15:00:00.000Z";
  await syncAppointments(NOW);
  forget("m1");

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

test("an event already gone is recorded as removed, never as his no", async () => {
  await writeAgreed();
  events.clear();
  forget("m1");

  await syncAppointments(NOW);
  expect(lastOp()).toBe("removed");
});

const night: Appointment = {
  allDay: false,
  end: "2031-03-12 17:00",
  id: "apt_000000000001",
  observations: [FIRST, SECOND],
  place: "The clinic",
  start: "2031-03-12 16:00",
  timeGuessed: false,
  title: "Session at the clinic",
  zone: null,
};

test("a night's appointment with a fact left is read no more, but its event stays; with none left it goes", async () => {
  await writeNightAppointments([night]);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);

  forget("m1");
  expect(readStoredAppointments()?.appointments).toEqual([]);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);

  forget("m2");
  await syncAppointments(NOW);
  expect(events.size).toBe(0);
});

test("words cut from a fact's line hide the appointment but keep its event", async () => {
  await writeNightAppointments([{ ...night, observations: [FIRST] }]);
  await syncAppointments(NOW);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: NOW.toISOString(),
      cuts: [
        {
          digest: "0123456789abcdef",
          from: 0,
          ref: "msg:whatsapp|m1",
          to: 3,
        },
      ],
      kind: "deleted",
      oldHashes: [],
      refs: [],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(readStoredAppointments()?.appointments).toEqual([]);

  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

test("a night's event stays while another read of the same time survives under another id, ahead or past", async () => {
  await writeNightAppointments([{ ...night, observations: [FIRST] }]);
  await syncAppointments(NOW);
  const [first] = events.keys();
  agreed(
    "2031-03-12 16:00",
    ["whatsapp|m1"],
    ARRIVAL_AT,
    null,
    "2031-03-12 17:00"
  );
  agreed(
    "2031-03-12 16:00",
    ["whatsapp|m2"],
    ARRIVAL_AT,
    null,
    "2031-03-12 17:00"
  );
  forget("m1");

  await syncAppointments(NOW);
  expect(events.has(first ?? "")).toBe(true);
  await syncAppointments(new Date("2031-04-30T09:00:00Z"));
  expect(events.has(first ?? "")).toBe(true);
});
