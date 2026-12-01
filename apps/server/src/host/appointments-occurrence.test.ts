import { expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { writeWhole } from "../core/files";
import { appointments, readAppointments } from "../memory/appointments";
import { readReplyPath, ZONES } from "../memory/memory-files";
import { readAppointmentSheet } from "../memory/read-appointments";
import type { People } from "../memory/who";
import { noteZone, noteZones } from "../memory/zones";
import type { Appointment } from "../records/appointment";
import { Observation } from "../records/observation";
import {
  readPublishedMeeting,
  removeAppointment,
  syncAppointments,
} from "./appointments-calendar";
import {
  ARRIVAL_AT,
  agreed,
  events,
  NOW,
  noReads,
  pushed,
  useAppointmentCalendar,
  writeNightAppointments,
} from "./appointments-calendar-test-harness";

useAppointmentCalendar();

type NightReading = Pick<
  Appointment,
  "start" | "end" | "allDay" | "zone" | "title" | "observations"
> & { ref?: string; when?: string };

async function runNight(at: Date, readings: NightReading[]) {
  const unit = "unit_0000000000aa";
  const who = await import("../memory/who");
  const people = spyOn(who, "readPeople").mockResolvedValue({} as People);
  const facts = spyOn(who, "observationsNow").mockResolvedValue({
    all: [],
    observations: readings.flatMap((a) =>
      a.observations.map((id) => ({
        ...Observation.parse({
          area: null,
          at: ARRIVAL_AT,
          confidence: 1,
          date: "2031-03-10",
          id,
          importance: 1,
          madeBy: { model: "m", prompt: "p", run: "r", unitHash: "h" },
          modality: "plan",
          quote: "A meeting",
          schemaVersion: 1,
          source: { channel: "whatsapp", ref: a.ref ?? "m1" },
          speaker: "person:me",
          subjects: [],
          text: "A meeting",
          type: "promise",
          tz: "Europe/Paris",
          unit,
          validFrom: null,
          validTo: null,
          when: a.when ?? a.start.slice(0, 10),
        }),
        refiled: false,
        speakerName: undefined,
        unmapped: false,
      }))
    ),
    statusInputs: {
      corrections: [],
      live: new Set([unit]),
      retired: new Map(),
      standing: new Map(),
    },
  });
  const reply = spyOn(
    await import("../models/llm"),
    "askOnce"
  ).mockResolvedValue({
    appointments: readings.map(({ observations, ref: _, when: __, ...a }) => ({
      ...a,
      facts: observations,
      place: null,
      timeGuessed: false,
    })),
  });
  try {
    setSystemTime(at);
    await appointments();
    return readAppointments()?.appointments ?? [];
  } finally {
    setSystemTime();
    reply.mockRestore();
    facts.mockRestore();
    people.mockRestore();
  }
}

test("mismatched provider identity blocks both sheet bounds and Remove", async () => {
  agreed("2031-03-12 09:00", ["whatsapp|m1"], ARRIVAL_AT, "Europe/Paris");
  await syncAppointments(NOW);
  const ev = events.get("ev1");
  const id = ev?.props.lifeAppointment;
  if (!(ev && id)) {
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
    if (!(ev && id)) {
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
    const starts = [...events.values()].map((e) => e.from).toSorted();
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
    noteZone("Europe/Paris", new Date("2031-03-10T07:00:00Z"));
    agreed(`${day} 09:00`, ["whatsapp|m1"]);
    await syncAppointments(NOW);
    const id = events.get("ev1")?.props.lifeAppointment;
    if (!id) {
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
    if (!gapId) {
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
  } finally {
    rmSync(readReplyPath(gapAt), { force: true });
    writeWhole(ZONES, saved);
  }
});

test("pending Bangkok->Los Angeles cut keeps a still-upcoming Nov 30 afternoon meeting alongside Dec 1", async () => {
  const saved = readFileSync(ZONES, "utf8");
  // 2026-11-30T22:00:00Z is Dec 1 05:00 in Bangkok, but Nov 30 14:00 in Los Angeles.
  const now = new Date("2026-11-30T22:00:00Z");
  try {
    noteZones([{ from: "2026-11-01T00:00:00Z", tz: "Asia/Bangkok" }]);
    noteZone("America/Los_Angeles", new Date("2026-11-30T20:00:00Z"));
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
