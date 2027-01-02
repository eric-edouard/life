import { expect, spyOn, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { appendJsonl } from "../../core/jsonl";
import { recentEvents } from "../../core/log";
import { pushIdOf } from "../../core/push-id";
import { setSettings } from "../../core/settings";
import { readAppointmentEvents } from "../../memory/appointments/appointments";
import { meetingTimingOf } from "../../memory/appointments/arrival-appointments";
import { plannedOf } from "../../memory/appointments/planned-appointments";
import { readAppointmentSheet } from "../../memory/lookups/read-appointments";
import { READS } from "../../memory/people/read-replies";
import {
  APPOINTMENT_EVENTS,
  readReplyPath,
} from "../../memory/store/memory-paths";
import type { Appointment } from "../../records/appointment";
import { AppointmentEvent } from "../../records/appointment-event";
import {
  ARRIVAL_AT,
  agreed,
  calendar,
  events,
  fake,
  LATER_AT,
  NOW,
  noReads,
  pushed,
  updates,
  useAppointmentCalendar as setupAppointmentCalendar,
  writeNightAppointments,
} from "../../test-data/appointments-calendar-test-harness";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  appointmentDraft,
  readPublishedMeeting,
  removeAppointment,
  restoreAppointment,
  syncAppointments,
} from "./appointments-calendar";

setupAppointmentCalendar();

const appointment = (over: Partial<Appointment> = {}): Appointment => ({
  allDay: false,
  end: "2026-11-11 17:00",
  id: "apt_000000000001",
  observations: ["obs_000000000001"],
  place: "The clinic",
  start: "2026-11-11 16:00",
  timeGuessed: true,
  title: "Session at the clinic",
  zone: null,
  ...over,
});

test("an appointment at a place carries its map links by name; one with no place has none", () => {
  expect(appointmentDraft(appointment(), false).text).toContain(
    "Google Maps: https://www.google.com/maps/search/?api=1&query=The%20clinic\nApple Maps: https://maps.apple.com/?q=The%20clinic\n"
  );
  // A long place and a long list of facts: the links stay, the text fits Google's 8,192.
  const long = appointmentDraft(
    appointment({
      observations: Array.from(
        { length: 500 },
        (_, i) => `obs_${`${i}`.padStart(12, "0")}`
      ),
      place: "ที่".repeat(66),
    }),
    false
  ).text;
  expect(long.length).toBeLessThan(8192);
  expect(long).toContain("Apple Maps: ");
  expect(
    appointmentDraft(appointment({ place: null }), false).text
  ).not.toContain("maps");
});

test("an unconfirmed appointment is marked (Life); confirming it changes its event, its time guess is said", () => {
  const open = appointmentDraft(appointment(), false);
  const sure = appointmentDraft(appointment(), true);
  expect(open.summary).toBe("(Life) Session at the clinic");
  expect(sure.summary).toBe("Session at the clinic");
  expect(open.hash).not.toBe(sure.hash);
  expect(open.text).toContain("not confirmed yet");
  expect(open.text).toContain("The time is Life's guess.");
  expect(open.text).toContain("obs_000000000001");
  expect(open.allDay).toBe(false);
  // A trip of whole days: its last day inclusive, the event's end exclusive.
  const trip = appointmentDraft(
    appointment({ allDay: true, end: "2026-11-19", start: "2026-11-17" }),
    false
  );
  expect(trip).toMatchObject({
    allDay: true,
    from: "2026-11-17",
    to: "2026-11-20",
  });
});

test("an agreed appointment with a null link omits the meeting link line", () => {
  const draft = appointmentDraft(
    {
      ...appointment(),
      agreed: { link: null, unit: "u_1" },
    },
    false
  );
  expect(draft.text).not.toContain("Meeting link:");
  expect(draft.text).toContain("Agreed in u_1.");
});

test("an event Life wrote and no longer lists is a refusal only when Google says it is gone", async () => {
  const now = new Date("2026-11-08T10:00:00Z");
  const line = (id: string, event: string) =>
    AppointmentEvent.parse({
      appointment: id,
      at: now.toISOString(),
      calendar: "cal",
      event,
      observations: ["obs_000000000001"],
      op: "created",
      schemaVersion: 1,
    });
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    line("apt_000000000001", "listed"),
    line("apt_000000000002", "deleted"),
    line("apt_000000000003", "moved"),
    line("apt_000000000004", "unreadable"),
    line("apt_000000000006", "gone"),
    { ...line("apt_000000000006", "gone"), op: "removed" },
    { ...line("apt_000000000007", "elsewhere"), calendar: "old" },
  ]);
  const list = [1, 2, 3, 4, 5, 6, 7].map((n) =>
    appointment({ id: `apt_00000000000${n}` })
  );
  await writeNightAppointments(list);
  events.set("listed", {
    allDay: false,
    props: { lifeAppointment: list[0]?.id ?? "", lifeOutput: "appointments" },
  });
  // regression case: appointment-read-failure-visible
  const read = spyOn(fake, "read").mockImplementation((id) => {
    if (id === "unreadable") {
      return Promise.reject(new Error("offline"));
    }
    return Promise.resolve(
      id === "moved"
        ? {
            end: { dateTime: "2020-01-01T09:00:00Z" },
            extendedProperties: {
              private: {
                lifeAppointment: "apt_000000000003",
                lifeOutput: "appointments",
              },
            },
            id,
            start: { dateTime: "2020-01-01T08:00:00Z" },
          }
        : null
    );
  });
  try {
    expect(await syncAppointments(now)).toMatchObject({
      appointments: 4,
      created: 3,
      updated: 1,
    });
    expect(
      (await recentEvents(1, "run.error")).some(
        (e) => e.step === "appointmentsCalendar.read" && e.error === "offline"
      )
    ).toBe(true);
    expect([...events.values()].map((e) => e.props.lifeAppointment)).toEqual([
      "apt_000000000001",
      "apt_000000000005",
      "apt_000000000006",
      "apt_000000000007",
    ]);
    expect(await syncAppointments(now)).toMatchObject({
      appointments: 4,
      created: 0,
    });
  } finally {
    read.mockRestore();
  }
  const { byAppointment, refused } = readAppointmentEvents();
  expect(byAppointment.get("apt_000000000002")?.op).toBe("refused");
  expect(byAppointment.get("apt_000000000004")?.op).toBe("created");
  expect([...refused.values()]).toEqual([["obs_000000000001"]]);
});

test("an appointment agreed in new lines is written once, pushed once by an opaque id; the first per start is kept", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  agreed("2031-03-12 10:00", ["whatsapp|m2"]);
  // One already over is never written.
  agreed("2031-03-01 10:00", ["whatsapp|m3"]);
  expect(await syncAppointments(NOW)).toMatchObject({ created: 1 });
  const [event] = [...events.values()];
  expect(event?.props.lifeOutput).toBe("appointments");
  // He agreed it: busy at once.
  expect(event?.busy).toBe(true);
  const id = event?.props.lifeAppointment ?? "";
  expect(readAppointmentEvents().byAppointment.get(id)).toMatchObject({
    messages: ["whatsapp|m1"],
    op: "created",
  });
  expect(pushed).toHaveBeenCalledTimes(1);
  expect(pushed.mock.calls[0]?.[0]).toEqual({
    kind: "calendar.added",
    level: "passive",
    pushId: pushIdOf(id),
  });
  // Written again (deleted by Life, back), never pushed again.
  events.clear();
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    AppointmentEvent.parse({
      ...readAppointmentEvents().byAppointment.get(id),
      op: "removed",
    }),
  ]);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);
  expect(pushed).toHaveBeenCalledTimes(1);
  // Past the window it is read in, its event stays until it ends.
  rmSync(readReplyPath(ARRIVAL_AT), { force: true });
  await syncAppointments(NOW);
  expect(events.size).toBe(1);
});

test("one draft per meeting: the night's and the arrival's of one start are one, agreed with its link, under the id that has an event; one over is left out", () => {
  const arrival = (id: string, start: string, end: string) => ({
    allDay: false,
    at: ARRIVAL_AT,
    end,
    id,
    link: "https://meet.example.com/kit-lou",
    messages: ["whatsapp|m1"],
    place: null,
    quote: "see you then",
    start,
    title: "Coffee with Kit",
    unit: "unit_0000000000aa",
    zone: "UTC",
  });
  const firstNight = appointment({
    end: "2031-03-12 11:00",
    id: "apt_000000000011",
    start: "2031-03-12 10:00",
    zone: "UTC",
  });
  const night = [firstNight];
  const arrivals = [
    arrival("apt_0000000000aa", "2031-03-12 10:00", "2031-03-12 11:00"),
    // Ended at 08:00 today, read late: never written.
    arrival("apt_0000000000bb", "2031-03-10 07:00", "2031-03-10 08:00"),
  ];
  // A published arrival still ahead at 10:30 UTC joins the explicit venue time, even if its unzoned wall time has passed.
  const publishedArrival = {
    ...arrival("apt_0000000000aa", "2031-03-12 01:00", "2031-03-12 02:00"),
    zone: null,
  };
  const venue = plannedOf(
    night,
    [publishedArrival],
    new Map(),
    (id) => id === publishedArrival.id,
    new Date("2031-03-12T10:30:00Z"),
    new Map([
      [
        publishedArrival.id,
        {
          from: "2031-03-12T10:00:00.000Z",
          timing: meetingTimingOf(publishedArrival),
          to: "2031-03-12T11:00:00.000Z",
        },
      ],
    ])
  );
  expect(venue).toMatchObject([
    {
      agreed: { unit: publishedArrival.unit },
      id: publishedArrival.id,
      zone: "UTC",
    },
  ]);
  const fresh = plannedOf(night, arrivals, new Map(), () => false, NOW);
  expect(fresh.map((a) => [a.id, "agreed" in a && a.agreed])).toEqual([
    [
      "apt_0000000000aa",
      { link: "https://meet.example.com/kit-lou", unit: "unit_0000000000aa" },
    ],
  ]);
  const held = plannedOf(
    night,
    arrivals,
    new Map(),
    (id) => id === "apt_000000000011",
    NOW
  );
  expect(held.map((a) => a.id)).toEqual(["apt_000000000011"]);
  // Its own id's night first: a second night of the same start never takes it.
  const two = plannedOf(
    [firstNight, { ...firstNight, id: "apt_0000000000aa" }],
    arrivals,
    new Map(),
    () => true,
    NOW
  );
  expect(two.map((a) => [a.id, "agreed" in a && Boolean(a.agreed)])).toEqual([
    ["apt_000000000011", false],
    ["apt_0000000000aa", true],
  ]);
  // Past the arrival's window, its event's mark keeps it agreed, link and all.
  const [kept = firstNight] = plannedOf(
    night,
    [],
    new Map([["apt_000000000011", { link: "https://meet.example.com/x" }]]),
    () => true,
    NOW
  );
  const draft = appointmentDraft(kept, false);
  expect(draft.text).toContain("Meeting link: https://meet.example.com/x");
  expect(draft.hash).not.toBe(appointmentDraft(firstNight, false).hash);
  // A whole day: the same day in another zone is another meeting, never joined.
  const day = { allDay: true, end: "2031-06-01", start: "2031-06-01" };
  const apart = plannedOf(
    [appointment({ ...day, id: "apt_000000000012", zone: "Asia/Tokyo" })],
    [
      {
        ...arrival("apt_0000000000cc", "", ""),
        ...day,
        zone: "America/New_York",
      },
    ],
    new Map(),
    () => false,
    NOW
  );
  expect(apart.map((a) => a.id)).toEqual([
    "apt_000000000012",
    "apt_0000000000cc",
  ]);
});

test("with no night file yet, no event Life wrote is removed", async () => {
  events.set("ev1", {
    allDay: false,
    props: { lifeAppointment: "apt_000000000011", lifeOutput: "appointments" },
  });
  await syncAppointments(NOW);
  expect([...events.keys()]).toEqual(["ev1"]);
});

test("the night's reading of an arrival's meeting keeps its event, busy, with its link and source; a later reply of its start keeps its id", async () => {
  agreed("2031-06-01 10:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  const [event, first] = [...events][0] ?? [];
  const writeNight = (nightId: string) =>
    writeNightAppointments([
      appointment({
        end: "2031-06-01 11:00",
        id: nightId,
        start: "2031-06-01 10:00",
      }),
    ]);
  await writeNight("apt_000000000011");
  await syncAppointments(NOW);
  expect([...events.keys()]).toEqual([event ?? ""]);
  // Its sheet shows what the calendar holds: the night's reading, under the arrival's id.
  expect(
    await readAppointmentSheet(
      { appointment: first?.props.lifeAppointment ?? "" },
      noReads,
      NOW
    )
  ).toMatchObject({
    link: "https://meet.example.com/kit-lou",
    title: "Session at the clinic",
  });
  expect(updates.at(-1)).toMatchObject({ busy: true, id: event });
  expect(updates.at(-1)?.description).toContain(
    "Meeting link: https://meet.example.com/kit-lou"
  );
  expect(updates.at(-1)?.description).toContain("Agreed in unit_0000000000aa");
  // The night's next reading takes the arrival's id (`arrivalOf`); past the reply's window the event stays, busy.
  const id = first?.props.lifeAppointment ?? "";
  await writeNight(id);
  const later = new Date("2031-04-15T09:00:00Z");
  await syncAppointments(later);
  expect([...events.keys()]).toEqual([event ?? ""]);
  expect(updates.at(-1)).toMatchObject({ busy: true, id: event });
  // Its sheet, by its push's id, past the reply's window: the night's reading with the arrival's link, as written.
  const sheet = await readAppointmentSheet(
    { pushId: pushIdOf(id) },
    noReads,
    later
  );
  expect(sheet).toMatchObject({
    addedAt: NOW.toISOString(),
    appointment: id,
    link: "https://meet.example.com/kit-lou",
  });
  // One never written has no sheet.
  expect(
    await readAppointmentSheet(
      { appointment: "apt_00000000ffff" },
      noReads,
      later
    )
  ).toBeNull();
  // Deleted by him while the first reply is read; then that reply out of the window, a second of the same start in
  // it, the night's reading still there: the same id, never written again.
  events.clear();
  await syncAppointments(NOW);
  agreed("2031-06-01 10:00", ["whatsapp|m5"], LATER_AT);
  await syncAppointments(later);
  await syncAppointments(later);
  expect(events.size).toBe(0);
  expect(
    readAppointmentEvents().byAppointment.get(
      first?.props.lifeAppointment ?? ""
    )?.op
  ).toBe("refused");
  expect(pushed).toHaveBeenCalledTimes(1);
});

const lastOp = (id: string) =>
  readAppointmentEvents().byAppointment.get(id)?.op;

test("his Remove deletes the event and is never written over; his Undo writes it again; a failed delete records nothing", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  const [event, e] = [...events][0] ?? [];
  const id = e?.props.lifeAppointment ?? "";
  const failure = spyOn(fake, "remove").mockRejectedValueOnce(
    new Error("gog calendar delete: offline")
  );
  const failed = await removeAppointment(id, NOW);
  expect(failed).toMatchObject({ result: "failed" });
  expectWire("remove_or_restore_life_appointment_failed", failed);
  expect(lastOp(id)).toBe("created");
  failure.mockRestore();
  // Still listed by Google a moment after his Remove: the sync's delete never writes over his no.
  const listed = new Map(events);
  expect(await removeAppointment(id, NOW)).toEqual({ result: "removed" });
  expect(events.has(event ?? "")).toBe(false);
  for (const [key, value] of listed) {
    events.set(key, value);
  }
  await syncAppointments(NOW);
  await syncAppointments(NOW);
  expect(lastOp(id)).toBe("refused");
  expect([...events.keys()]).toEqual([event ?? ""]);
  // His Undo while Google still lists the event his Remove deleted: written again all the same.
  expect(await restoreAppointment(id, NOW)).toEqual({ result: "restored" });
  expect(lastOp(id)).toBe("created");
  expect(events.size).toBe(2);
  // The next sync, Google still listing the deleted one first: the one his Undo wrote stays.
  const written = readAppointmentEvents().byAppointment.get(id)?.event ?? "";
  await syncAppointments(NOW);
  expect([...events.keys()]).toEqual([written]);
  expect(lastOp(id)).toBe("created");
  expect(pushed).toHaveBeenCalledTimes(1);
});

test("his Remove holds in another calendar; his Undo is its own outcome, whatever fails after it; one he confirmed comes back confirmed", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  const [event, e] = [...events][0] ?? [];
  if (event === undefined || !e) {
    throw new Error("missing created event");
  }
  const id = e.props.lifeAppointment ?? "";
  // An agent confirmed it with him.
  events.set(event, {
    ...e,
    props: { ...e.props, lifeConfirmed: "yes" },
  });
  expect(await removeAppointment(id, NOW)).toEqual({ result: "removed" });
  setSettings({
    appointmentsCalendar: { account: "a@example.com", calendar: "other" },
  });
  await syncAppointments(NOW);
  await syncAppointments(NOW);
  expect(events.size).toBe(0);
  expect(lastOp(id)).toBe("refused");
  // A second meeting that cannot be written: his Undo still says restored once its own event is written.
  agreed("2031-03-13 10:00", ["whatsapp|m2"]);
  const { create } = fake;
  fake.create = (f, props) =>
    f.summary?.includes("Coffee") === true && props.lifeAppointment !== id
      ? Promise.reject(new Error("gog calendar create: offline"))
      : create(f, props);
  expect(await restoreAppointment(id, NOW)).toEqual({ result: "restored" });
  fake.create = create;
  expect(lastOp(id)).toBe("created");
  const [back] = [...events.values()];
  expect(back).toMatchObject({ busy: true, props: { lifeConfirmed: "yes" } });
  expect(back?.summary).toBe("Coffee with Kit");
});

test("Undo of one Life no longer holds is refused again; with the calendar off nothing runs", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  const id = [...events.values()][0]?.props.lifeAppointment ?? "";
  await removeAppointment(id, NOW);
  rmSync(readReplyPath(ARRIVAL_AT), { force: true });
  expect(await restoreAppointment(id, NOW)).toMatchObject({
    result: "failed",
  });
  expect(lastOp(id)).toBe("refused");
  setSettings({ appointmentsCalendar: undefined });
  const calls = calendar.mock.calls.length;
  expect(await syncAppointments(NOW)).toBeNull();
  expect(calendar.mock.calls.length).toBe(calls);
});

test("a night-only appointment he confirmed comes back confirmed after his Remove and Undo: its title, busy", async () => {
  await writeNightAppointments([
    appointment({ end: "2031-03-12 11:00", start: "2031-03-12 10:00" }),
  ]);
  await syncAppointments(NOW);
  const [event, e] = [...events][0] ?? [];
  if (event === undefined || !e) {
    throw new Error("missing created event");
  }
  expect(e).toMatchObject({
    busy: false,
    summary: "(Life) Session at the clinic",
  });
  events.set(event, {
    ...e,
    props: { ...e.props, lifeConfirmed: "yes" },
  });
  expect(await removeAppointment("apt_000000000001", NOW)).toEqual({
    result: "removed",
  });
  expect(await restoreAppointment("apt_000000000001", NOW)).toEqual({
    result: "restored",
  });
  const [back] = [...events.values()];
  expect(back).toMatchObject({
    busy: true,
    props: { lifeConfirmed: "yes" },
    summary: "Session at the clinic",
  });
});

test("remove_or_restore_life_appointment is his token's only; read_life_calendar_appointment finds one by its push's id", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  const id = [...events.values()][0]?.props.lifeAppointment ?? "";
  const ToolResult = z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  });
  const call = async (name: string, args: object, over = {}) => {
    const res = await rpc(await token(over), "tools/call", {
      arguments: args,
      name,
    });
    const body: unknown = res.json;
    return ToolResult.parse(
      typeof body === "object" && body !== null && "result" in body
        ? body.result
        : undefined
    );
  };
  const byAgent = await call("remove_or_restore_life_appointment", {
    action: "remove",
    appointment: id,
  });
  expect(byAgent.isError).toBe(true);
  expect(lastOp(id)).toBe("created");
  const read = await call("read_life_calendar_appointment", {
    pushId: pushIdOf(id),
  });
  const readText = read.content[0]?.text ?? "";
  expect(JSON.parse(readText)).toMatchObject({
    appointment: id,
    link: "https://meet.example.com/kit-lou",
    removedAt: null,
    title: "Coffee with Kit",
  });
  // Its push's id is keyed by this run's secret: the fixture holds a steady one.
  const steadyPush = (text: string) => ({
    ...z.record(z.string(), z.unknown()).parse(JSON.parse(text)),
    pushId: "0123456789abcdef",
  });
  expectWire("read_life_calendar_appointment", steadyPush(readText), true);
  expect(
    (
      await call("read_life_calendar_appointment", {
        appointment: id,
        pushId: "0".repeat(16),
      })
    ).isError
  ).toBe(true);
  const mine = await call(
    "remove_or_restore_life_appointment",
    { action: "remove", appointment: id },
    { agent: undefined }
  );
  const mineText = mine.content[0]?.text ?? "";
  expect(JSON.parse(mineText)).toEqual({ result: "removed" });
  expectWire("remove_or_restore_life_appointment_removed", mineText);
  // Removed from the push: its sheet opens as removed.
  const removed = await call("read_life_calendar_appointment", {
    appointment: id,
  });
  expectWire(
    "read_life_calendar_appointment_removed",
    steadyPush(removed.content[0]?.text ?? ""),
    true
  );
});

test("an older confirmed event adopts its published instants, keeps them on a second sync and moves on a source edit", async () => {
  const a = appointment({ end: "2031-03-12 10:00", start: "2031-03-12 09:00" });
  await writeNightAppointments([a]);
  await syncAppointments(NOW);
  const e = events.get("ev1");
  if (!e) {
    throw new Error("missing event");
  }
  const { lifeTiming: _legacy, ...props } = e.props;
  e.props = { ...props, lifeConfirmed: "yes" };
  e.from = "2031-03-12T08:00:00.000Z";
  e.to = "2031-03-12T09:00:00.000Z";
  expect(await syncAppointments(NOW)).toMatchObject({ created: 0, updated: 1 });
  expect(events.get("ev1")).toMatchObject({ from: e.from, to: e.to });
  expect(events.get("ev1")?.props.lifeTiming).toBeTruthy();
  expect(await syncAppointments(NOW)).toMatchObject({ updated: 0 });
  const sheet = await readAppointmentSheet(
    { appointment: a.id },
    { ...noReads, published: readPublishedMeeting },
    NOW
  );
  expect(sheet).toMatchObject({ endsAt: e.to, startsAt: e.from });
  a.start = "2031-03-12 12:00";
  a.end = "2031-03-12 13:00";
  await writeNightAppointments([a]);
  expect(await syncAppointments(NOW)).toMatchObject({ updated: 1 });
  expect(events.get("ev1")).toMatchObject({
    from: appointmentDraft(a, true).from,
    to: appointmentDraft(a, true).to,
  });
});

test("a pre-upgrade unzoned event without lifeTiming still moves when rescheduled before its first sync", async () => {
  const a = appointment({ end: "2031-03-12 10:00", start: "2031-03-12 09:00" });
  await writeNightAppointments([a]);
  await syncAppointments(NOW);
  const e = events.get("ev1");
  if (!e) {
    throw new Error("missing event");
  }
  const {
    lifeStart: _start,
    lifeTiming: _timing,
    lifeZone: _zone,
    ...legacyProps
  } = e.props;
  e.props = legacyProps;
  e.from = "2031-03-12T08:00:00.000Z";
  e.to = "2031-03-12T09:00:00.000Z";

  a.start = "2031-03-20 15:00";
  a.end = "2031-03-20 16:00";
  await writeNightAppointments([a]);
  expect(await syncAppointments(NOW)).toMatchObject({ created: 0, updated: 1 });
  expect(events.get("ev1")).toMatchObject({
    from: appointmentDraft(a, false).from,
    to: appointmentDraft(a, false).to,
  });
});

test("his `calendarReminderMinutes` sets the popup on Life's events, 0 none; the default 30 keeps every event's hash", async () => {
  agreed("2031-03-12 10:00", ["whatsapp|m1"]);
  try {
    await syncAppointments(NOW);
    const [[id, first] = []] = [...events];
    expect(first).toMatchObject({ reminders: ["popup:30m"] });
    setSettings({ preferences: { calendarReminderMinutes: 0 } });
    await syncAppointments(NOW);
    // A change rewrites the event, with no reminder at all.
    expect(events.get(id ?? "")).toMatchObject({ reminders: [] });
    expect(events.get(id ?? "")?.props.lifeHash).not.toBe(
      first?.props.lifeHash
    );
    setSettings({ preferences: null });
    await syncAppointments(NOW);
    expect(events.get(id ?? "")?.props.lifeHash).toBe(first?.props.lifeHash);
  } finally {
    setSettings({ preferences: null });
  }
});

test("a plan cancelled later in a chat removes Life's calendar event, never a non-Life event, and respects owner Undo", async () => {
  agreed("2031-03-12 19:00", ["whatsapp|m1"]);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);
  const [[evId, created] = []] = [...events];
  const aptId = created?.props.lifeAppointment ?? "";
  expect(aptId).toStartWith("apt_");

  // Write a newer cancellation read for `aptId`.
  const cancelAt = new Date(NOW.getTime() + 60_000).toISOString();
  appendFileSync(
    readReplyPath(NOW.toISOString()),
    `${JSON.stringify({
      at: cancelAt,
      madeBy: {
        model: "test",
        prompt: READS.arrival_appointment.prompt,
        run: "r-cancel",
      },
      messages: ["whatsapp|m2"],
      promptDigest: "0123456789abcdef",
      read: "arrival_appointment",
      reply: {
        agreed: false,
        cancelled: [{ id: aptId, quote: "Friday dinner is off" }],
      },
      schemaVersion: 1,
      starts: [0],
      unit: "unit_000000000002",
    })}\n`
  );

  // Sync removes Life's own event and records `removed` (not `refused`).
  const res = await syncAppointments(new Date(NOW.getTime() + 120_000));
  expect(res).toMatchObject({ removed: 1 });
  expect(events.has(evId ?? "")).toBe(false);
  expect(readAppointmentEvents().byAppointment.get(aptId)?.op).toBe("removed");

  // If the owner later restores (Undo) after the cancellation, the event comes back and stays on the next sync.
  const undoAt = new Date(NOW.getTime() + 180_000);
  appendFileSync(
    APPOINTMENT_EVENTS,
    `${JSON.stringify({
      appointment: aptId,
      at: undoAt.toISOString(),
      calendar: "primary",
      event: evId ?? "ev1",
      messages: ["whatsapp|m1"],
      op: "restored",
      schemaVersion: 1,
    })}\n`
  );
  await syncAppointments(new Date(NOW.getTime() + 240_000));
  expect(events.size).toBe(1);
  await syncAppointments(new Date(NOW.getTime() + 300_000));
  expect(events.size).toBe(1);
});

test("cancelled moved/nightly-joined plan does not resurrect via its moved arrival after night drops it, and non-Life live event is refused with removed=0", async () => {
  // Nightly plan `apt_000000000010` at 2031-03-14 20:00 is synced first (so it owns the event id), then joined with an arrival at the same time.
  const nightApt = appointment({
    end: "2031-03-14 21:00",
    id: "apt_000000000010",
    start: "2031-03-14 20:00",
  });
  await writeNightAppointments([nightApt]);
  await syncAppointments(NOW);
  agreed("2031-03-14 20:00", ["whatsapp|m-moved"]);
  await syncAppointments(NOW);
  expect(events.size).toBe(1);
  const [[evId] = []] = [...events];

  // Cancel under `apt_000000000010`.
  const cancelAt = new Date(NOW.getTime() + 60_000).toISOString();
  appendFileSync(
    readReplyPath(NOW.toISOString()),
    `${JSON.stringify({
      at: cancelAt,
      madeBy: {
        model: "test",
        prompt: READS.arrival_appointment.prompt,
        run: "r-cancel-moved",
      },
      messages: ["whatsapp|m-cancel-moved"],
      promptDigest: "0123456789abcdef",
      read: "arrival_appointment",
      reply: {
        agreed: false,
        cancelled: [
          { id: "apt_000000000010", quote: "Saturday dinner is off" },
        ],
      },
      schemaVersion: 1,
      starts: [0],
      unit: "unit_000000000003",
    })}\n`
  );

  // First: if live calendar event lost its Life ownership properties, sync refuses to remove it and reports removed=0.
  const readSpy = spyOn(fake, "read").mockResolvedValueOnce({
    extendedProperties: { private: { lifeOutput: "other" } },
    id: evId ?? "ev1",
  });
  const refusedRes = await syncAppointments(new Date(NOW.getTime() + 120_000));
  readSpy.mockRestore();
  expect(refusedRes).toMatchObject({ removed: 0 });
  expect(events.has(evId ?? "")).toBe(true);
  expect(
    readAppointmentEvents().byAppointment.get("apt_000000000010")?.op
  ).toBe("created");

  // With intact Life ownership properties, sync removes it.
  const removedRes = await syncAppointments(new Date(NOW.getTime() + 180_000));
  expect(removedRes).toMatchObject({ removed: 1 });
  expect(events.size).toBe(0);

  // Next night rebuilds `appointments.json` without `apt_000000000010`: the older arrival at 2031-03-14 20:00 must NOT resurrect it.
  await writeNightAppointments([]);
  const afterNight = await syncAppointments(new Date(NOW.getTime() + 240_000));
  expect(afterNight).toMatchObject({ created: 0 });
  expect(events.size).toBe(0);
});
