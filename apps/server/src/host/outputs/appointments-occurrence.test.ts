import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { writeWhole } from "../../core/files";
import { readAppointmentSheet } from "../../memory/lookups/read-appointments";
import { readReplyPath, ZONES } from "../../memory/store/memory-paths";
import { noteZone, noteZones } from "../../memory/time/note-zones";
import {
  ARRIVAL_AT,
  agreed,
  events,
  NOW,
  noReads,
  pushed,
  readNightAppointments as runNight,
  useAppointmentCalendar as setupAppointmentCalendar,
  writeNightAppointments,
} from "../../test-data/appointments-calendar-test-harness";
import {
  readPublishedMeeting,
  removeAppointment,
  syncAppointments,
} from "./appointments-calendar";

setupAppointmentCalendar();

test("mismatched provider identity blocks both sheet bounds and Remove", async () => {
  agreed("2031-03-12 09:00", ["whatsapp|m1"], ARRIVAL_AT, "Europe/Paris");
  await syncAppointments(NOW);
  const ev = events.get("ev1");
  const id = ev?.props.lifeAppointment;
  if (!ev || id === undefined || id === "") {
    throw new Error("missing created event");
  }
  ev.props.lifeAppointment = "apt_0000000000ff";
  ev.from = "2031-03-12T15:00:00.000Z";
  ev.to = "2031-03-12T16:00:00.000Z";

  const sheet = await readAppointmentSheet(
    { appointment: id },
    { ...noReads, published: readPublishedMeeting },
    NOW
  );
  // Falls back to the verified occurrence stored in the ledger, never the mismatched provider bounds.
  expect(sheet?.startsAt).toBe("2031-03-12T08:00:00.000Z");
  const removed = await removeAppointment(id, NOW);
  expect(removed.result).toBe("failed");
  expect(events.has("ev1")).toBe(true);
});

test("a permanently mismatched receipt preserves its held row and does not starve unrelated meetings", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2033-07-01";
  const later = new Date("2031-04-15T09:00:00Z");
  try {
    noteZones([{ from: ARRIVAL_AT, tz: "Europe/Paris" }]);
    agreed(`${day} 09:00`, ["whatsapp|m1"]);
    await syncAppointments(NOW);
    const ev = events.get("ev1");
    const id = ev?.props.lifeAppointment;
    if (!ev || id === undefined || id === "") {
      throw new Error("missing created event");
    }
    await writeNightAppointments([
      {
        allDay: false,
        end: `${day} 10:00`,
        id,
        observations: ["obs_000000000001"],
        place: null,
        start: `${day} 09:00`,
        timeGuessed: false,
        title: "Held Paris meeting",
        zone: "Europe/Paris",
      },
      // The night never creates one (his answer 4): the unrelated meeting is one Life holds.
      {
        allDay: false,
        end: `${day} 15:00`,
        id: "apt_0000000000d2",
        observations: ["obs_000000000002"],
        place: null,
        start: `${day} 14:00`,
        timeGuessed: false,
        title: "Unrelated dentist",
        zone: "Europe/Paris",
      },
    ]);
    ev.props.lifeAppointment = "apt_0000000000ff";

    const projected = await runNight(later, [
      {
        allDay: false,
        end: `${day} 10:00`,
        observations: ["obs_000000000001"],
        ref: "m1",
        start: `${day} 09:00`,
        title: "Paris meeting",
        zone: "Europe/Paris",
      },
      {
        allDay: false,
        end: `${day} 15:00`,
        observations: ["obs_000000000002"],
        ref: "m2",
        start: `${day} 14:00`,
        title: "Unrelated dentist",
        zone: "Europe/Paris",
      },
    ]);
    expect(projected.map((a) => a.title).toSorted()).toEqual([
      "Held Paris meeting",
      "Unrelated dentist",
    ]);
  } finally {
    writeWhole(ZONES, saved);
  }
});

test("an invalid calendar date like 2027-02-29 is rejected without starving unrelated meetings", async () => {
  // The night never creates one (his answer 4): the valid meeting is one Life holds.
  await writeNightAppointments([
    {
      allDay: false,
      end: "2027-03-02 10:00",
      id: "apt_0000000000d3",
      observations: ["obs_000000000002"],
      place: null,
      start: "2027-03-02 09:00",
      timeGuessed: false,
      title: "Valid meeting",
      zone: "Europe/Paris",
    },
  ]);
  const projected = await runNight(new Date("2027-02-01T09:00:00Z"), [
    {
      allDay: false,
      end: "2027-02-29 10:00",
      observations: ["obs_000000000001"],
      ref: "m1",
      start: "2027-02-29 09:00",
      title: "Impossible date",
      when: "2027-02-28",
      zone: "Europe/Paris",
    },
    {
      allDay: false,
      end: "2027-03-02 10:00",
      observations: ["obs_000000000002"],
      ref: "m2",
      start: "2027-03-02 09:00",
      title: "Valid meeting",
      zone: "Europe/Paris",
    },
  ]);
  expect(projected.map((a) => a.title)).toEqual(["Valid meeting"]);
});

test("NY spring-gap arrivals match their published instants: 01:30 distinct, 02:30 and 03:30 deduplicated", async () => {
  const day = "2027-03-14";
  const at = `${day}T00:00:00.000Z`;
  const now = new Date(at);
  try {
    agreed(
      `${day} 01:30`,
      ["whatsapp|m1"],
      at,
      "America/New_York",
      `${day} 02:30`
    );
    agreed(
      `${day} 02:30`,
      ["whatsapp|m2"],
      at,
      "America/New_York",
      `${day} 03:30`
    );
    agreed(
      `${day} 03:30`,
      ["whatsapp|m3"],
      at,
      "America/New_York",
      `${day} 04:30`
    );
    const sync = await syncAppointments(now);
    expect(sync).toMatchObject({ appointments: 2, created: 2 });
    expect(pushed).toHaveBeenCalledTimes(2);
    const starts = [...events.values()]
      .map((e) => e.from)
      .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""));
    expect(starts).toEqual([
      "2027-03-14T06:30:00.000Z",
      "2027-03-14T07:30:00.000Z",
    ]);
  } finally {
    rmSync(readReplyPath(at), { force: true });
  }
});

test("extending an unzoned Paris meeting after moving to Tokyo preserves its confirmed start across syncs", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2027-01-15";
  const now = new Date("2027-01-10T09:00:00Z");
  try {
    noteZones([{ from: "2027-01-01T00:00:00Z", tz: "Europe/Paris" }]);
    await writeNightAppointments([
      {
        allDay: false,
        end: `${day} 10:00`,
        id: "apt_000000000010",
        observations: ["obs_000000000010"],
        place: null,
        start: `${day} 09:00`,
        timeGuessed: false,
        title: "Paris lunch prep",
        zone: null,
      },
    ]);
    await syncAppointments(now);
    const ev = events.get("ev1");
    if (!ev) {
      throw new Error("missing event");
    }
    ev.props.lifeConfirmed = "yes";
    expect(ev.from).toBe("2027-01-15T08:00:00.000Z");
    expect(ev.to).toBe("2027-01-15T09:00:00.000Z");

    // Move to Tokyo and extend only the end time to 11:00.
    noteZones([{ from: "2027-01-11T00:00:00Z", tz: "Asia/Tokyo" }]);
    await writeNightAppointments([
      {
        allDay: false,
        end: `${day} 11:00`,
        id: "apt_000000000010",
        observations: ["obs_000000000010"],
        place: null,
        start: `${day} 09:00`,
        timeGuessed: false,
        title: "Paris lunch prep",
        zone: null,
      },
    ]);
    const extended = await syncAppointments(new Date("2027-01-12T09:00:00Z"));
    expect(extended).toMatchObject({ created: 0, updated: 1 });
    expect(events.get("ev1")).toMatchObject({
      from: "2027-01-15T08:00:00.000Z",
      to: "2027-01-15T10:00:00.000Z",
    });
    // Second sync stays a no-op with the preserved publication zone.
    expect(
      await syncAppointments(new Date("2027-01-12T10:00:00Z"))
    ).toMatchObject({ created: 0, removed: 0, updated: 0 });
  } finally {
    writeWhole(ZONES, saved);
  }
});

test("Remove preserves published occurrence during pending Bangkok->Paris cut and on DST-gap sheet", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2033-07-01";
  const later = new Date("2031-04-15T09:00:00Z");
  const gapAt = "2027-03-14T00:00:00.000Z";
  try {
    // Pending cut: recorded Bangkok (+07), current zone Paris (Europe/Paris).
    noteZones([{ from: "2031-03-01T00:00:00Z", tz: "Asia/Bangkok" }]);
    await noteZone("Europe/Paris", new Date("2031-03-10T07:00:00Z"));
    agreed(`${day} 09:00`, ["whatsapp|m1"]);
    await syncAppointments(NOW);
    const id = events.get("ev1")?.props.lifeAppointment;
    if (id === undefined || id === "") {
      throw new Error("missing Paris event");
    }
    expect(events.get("ev1")?.from).toBe("2033-07-01T07:00:00.000Z");
    expect(await removeAppointment(id, NOW)).toEqual({ result: "removed" });

    // After the arrival reply expires, the night keeps the refused Paris ID and never republishes it.
    const night = await runNight(later, [
      {
        allDay: false,
        end: `${day} 10:00`,
        observations: ["obs_000000000011"],
        start: `${day} 09:00`,
        title: "Paris",
        zone: null,
      },
    ]);
    expect(night.map((a) => a.id)).toEqual([id]);
    expect(await syncAppointments(later)).toMatchObject({ created: 0 });

    // Removed newly published NY DST-gap event keeps 07:30Z on the sheet (not legacy 06:30Z).
    const gapNow = new Date(gapAt);
    agreed("2027-03-14 02:30", ["whatsapp|m9"], gapAt, "America/New_York");
    await syncAppointments(gapNow);
    const gapEv = [...events.values()].find(
      (e) => e.from === "2027-03-14T07:30:00.000Z"
    );
    const gapId = gapEv?.props.lifeAppointment;
    if (gapId === undefined || gapId === "") {
      throw new Error("missing DST gap event");
    }
    expect(await removeAppointment(gapId, gapNow)).toEqual({
      result: "removed",
    });
    const sheet = await readAppointmentSheet(
      { appointment: gapId },
      { ...noReads, published: readPublishedMeeting },
      gapNow
    );
    expect(sheet?.startsAt).toBe("2027-03-14T07:30:00.000Z");
    // Follow-up night + sync must keep the refused DST-gap ID and never republish it.
    const gapNight = await runNight(gapNow, [
      {
        allDay: false,
        end: "2027-03-14 03:30",
        observations: ["obs_000000000019"],
        ref: "m9",
        start: "2027-03-14 02:30",
        title: "Gap meeting",
        zone: "America/New_York",
      },
    ]);
    expect(gapNight.map((a) => a.id)).toEqual([gapId]);
    expect(await syncAppointments(gapNow)).toMatchObject({ created: 0 });
  } finally {
    rmSync(readReplyPath(gapAt), { force: true });
    writeWhole(ZONES, saved);
  }
});

test("direct calendar deletion of a rescheduled arrival stays refused across night replay and shows updated time", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2031-07-01";
  try {
    noteZones([{ from: ARRIVAL_AT, tz: "Europe/Paris" }]);
    agreed(`${day} 09:00`, ["whatsapp|m1"]);
    await syncAppointments(NOW);
    const id = events.get("ev1")?.props.lifeAppointment;
    if (id === undefined || id === "") {
      throw new Error("missing initial arrival event");
    }
    // Night #1 takes over the arrival ID at 09:00, then Night #2 reschedules it to 15:00.
    const takenOver = await runNight(NOW, [
      {
        allDay: false,
        end: `${day} 10:00`,
        observations: ["obs_000000000021"],
        ref: "m1",
        start: `${day} 09:00`,
        title: "Paris",
        zone: "Europe/Paris",
      },
    ]);
    expect(takenOver.map((a) => a.id)).toEqual([id]);
    const rescheduled = await runNight(NOW, [
      {
        allDay: false,
        end: `${day} 16:00`,
        observations: ["obs_000000000021"],
        ref: "m1",
        start: `${day} 15:00`,
        title: "Rescheduled Paris",
        zone: "Europe/Paris",
      },
    ]);
    expect(rescheduled.map((a) => a.id)).toEqual([id]);
    expect(await syncAppointments(NOW)).toMatchObject({
      created: 0,
      updated: 1,
    });
    expect(events.get("ev1")?.from).toBe("2031-07-01T13:00:00.000Z");

    // Owner deletes the moved event directly in Google Calendar.
    events.delete("ev1");
    expect(await syncAppointments(NOW)).toMatchObject({ created: 0 });

    // Next night + sync must keep the refused ID and never republish the 15:00 event.
    const replay = await runNight(new Date("2031-04-15T09:00:00Z"), [
      {
        allDay: false,
        end: `${day} 16:00`,
        observations: ["obs_000000000021"],
        ref: "m1",
        start: `${day} 15:00`,
        title: "Rescheduled Paris",
        zone: "Europe/Paris",
      },
    ]);
    expect(replay.map((a) => a.id)).toEqual([id]);
    expect(
      await syncAppointments(new Date("2031-04-15T09:00:00Z"))
    ).toMatchObject({ created: 0 });
    expect(events.size).toBe(0);
    const sheet = await readAppointmentSheet(
      { appointment: id },
      { ...noReads, published: readPublishedMeeting },
      new Date("2031-04-15T09:00:00Z")
    );
    expect(sheet?.startsAt).toBe("2031-07-01T13:00:00.000Z");
  } finally {
    writeWhole(ZONES, saved);
  }
});

test("pending Bangkok->Los Angeles cut keeps a still-upcoming Nov 30 afternoon meeting alongside Dec 1", async () => {
  const saved = readFileSync(ZONES, "utf8");
  // 2026-11-30T22:00:00Z is Dec 1 05:00 in Bangkok, but Nov 30 14:00 in Los Angeles.
  const now = new Date("2026-11-30T22:00:00Z");
  try {
    noteZones([{ from: "2026-11-01T00:00:00Z", tz: "Asia/Bangkok" }]);
    await noteZone("America/Los_Angeles", new Date("2026-11-30T20:00:00Z"));
    await writeNightAppointments([
      {
        allDay: false,
        end: "2026-11-30 18:00",
        id: "apt_000000000030",
        observations: ["obs_000000000030"],
        place: null,
        start: "2026-11-30 17:00",
        timeGuessed: false,
        title: "LA afternoon coffee",
        zone: null,
      },
      // The night never creates one (his answer 4): the Dec 1 meeting is one Life holds.
      {
        allDay: false,
        end: "2026-12-01 11:00",
        id: "apt_000000000031",
        observations: ["obs_000000000031"],
        place: null,
        start: "2026-12-01 10:00",
        timeGuessed: false,
        title: "Dec 1 standup",
        zone: null,
      },
    ]);
    const projected = await runNight(now, [
      {
        allDay: false,
        end: "2026-11-30 18:00",
        observations: ["obs_000000000030"],
        ref: "m30",
        start: "2026-11-30 17:00",
        title: "LA afternoon coffee",
        zone: null,
      },
      {
        allDay: false,
        end: "2026-12-01 11:00",
        observations: ["obs_000000000031"],
        ref: "m31",
        start: "2026-12-01 10:00",
        title: "Dec 1 standup",
        zone: null,
      },
    ]);
    expect(projected.map((a) => a.title).toSorted()).toEqual([
      "Dec 1 standup",
      "LA afternoon coffee",
    ]);
  } finally {
    writeWhole(ZONES, saved);
  }
});
