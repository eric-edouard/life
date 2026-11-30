import { expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { appendJsonl, writeWhole } from "../core/files";
import { appointments, readAppointments } from "../memory/appointments";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
  readReplyPath,
  ZONES,
} from "../memory/memory-files";
import { readAppointmentSheet } from "../memory/read-appointments";
import type { People } from "../memory/who";
import { noteZone, noteZones } from "../memory/zones";
import { AppointmentEvent } from "../records/appointment";
import { Observation } from "../records/observation";
import {
  readPublishedMeeting,
  removeAppointment,
  restoreAppointment,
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
} from "./appointments-calendar-test-harness";

useAppointmentCalendar();

test.each([
  [
    "Europe/Berlin",
    "2027-10-31",
    "2027-10-31T01:30:00.000Z",
    "apt_94e3086c479a",
  ],
  [
    "America/New_York",
    "2027-03-14",
    "2027-03-14T06:30:00.000Z",
    "apt_f0f0f7fa933b",
  ],
])(
  "replaying a prior %s arrival keeps its confirmed occurrence and its refusal",
  async (zone, day, from, id) => {
    const at = `${day}T00:00:00.000Z`;
    const now = new Date(at);
    try {
      agreed(`${day} 02:30`, ["whatsapp|m1"], at, zone);
      events.set("old", {
        allDay: false,
        from,
        props: {
          lifeAppointment: id,
          lifeConfirmed: "yes",
          lifeOutput: "appointments",
        },
        to: new Date(Date.parse(from) + 3_600_000).toISOString(),
      });
      appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
        AppointmentEvent.parse({
          appointment: id,
          at,
          calendar: "cal",
          event: "old",
          messages: ["whatsapp|m1"],
          op: "created",
          schemaVersion: 1,
        }),
      ]);
      expect(await syncAppointments(now)).toMatchObject({
        appointments: 1,
        created: 0,
      });
      expect([...events.keys()]).toEqual(["old"]);
      const read = () =>
        readAppointmentSheet(
          { appointment: id },
          { ...noReads, published: readPublishedMeeting },
          now
        );
      expect(await read()).toMatchObject({
        appointment: id,
        removedAt: null,
        startsAt: from,
      });
      expect(events.get("old")).toMatchObject({
        from,
        props: { lifeConfirmed: "yes" },
      });
      expect(await removeAppointment(id, now)).toEqual({ result: "removed" });
      expect(await syncAppointments(now)).toMatchObject({
        appointments: 0,
        created: 0,
      });
      expect(await read()).toMatchObject({
        appointment: id,
        removedAt: at,
        startsAt: from,
      });
      expect(events.size).toBe(0);
      expect(pushed).not.toHaveBeenCalled();
    } finally {
      rmSync(readReplyPath(at), { force: true });
    }
  }
);

test("a pending Bangkok to Paris cut resolves new civil times and Undo where he is", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const now = new Date("2031-03-10T19:00:00Z");
  try {
    noteZones([{ from: ARRIVAL_AT, tz: "Asia/Bangkok" }]);
    agreed("2031-03-11 09:00", ["whatsapp|m1"]);
    await syncAppointments(now);
    const id = events.get("ev1")?.props.lifeAppointment ?? "";
    expect(events.get("ev1")?.from).toBe("2031-03-11T02:00:00.000Z");
    await noteZone("Europe/Paris", now);
    agreed("2031-03-11 10:00", ["whatsapp|m2"]);
    agreed("2031-03-11 09:00", ["whatsapp|m3"], ARRIVAL_AT, "Asia/Tokyo");
    await syncAppointments(now);
    expect([...events.values()].map((e) => e.from)).toEqual([
      "2031-03-11T02:00:00.000Z",
      "2031-03-11T09:00:00.000Z",
      "2031-03-11T00:00:00.000Z",
    ]);
    await removeAppointment(id, now);
    expect(await restoreAppointment(id, now)).toEqual({ result: "restored" });
    expect(events.get("ev4")).toMatchObject({
      from: "2031-03-11T08:00:00.000Z",
      props: { lifeAppointment: id },
    });
  } finally {
    writeWhole(ZONES, saved);
  }
});

test.each([
  ["before expiry", NOW, null],
  ["after expiry", new Date("2031-04-15T09:00:00Z"), "Asia/Tokyo"],
] as const)(
  "the night and watcher keep the Paris event and distinguish Tokyo %s",
  async (_, nightAt, tokyoZone) => {
    const saved = readFileSync(ZONES, "utf8");
    const day = "2031-11-10";
    const tokyo = "obs_000000000010";
    const paris = "obs_000000000011";
    const unit = "unit_0000000000aa";
    const who = await import("../memory/who");
    const people = spyOn(who, "readPeople").mockResolvedValue({} as People);
    const facts = spyOn(who, "observationsNow").mockResolvedValue({
      all: [],
      observations: [tokyo, paris].map((id) => ({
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
          source: { channel: "whatsapp", ref: id },
          speaker: "person:me",
          subjects: [],
          text: "A meeting",
          type: "promise",
          tz: "Europe/Paris",
          unit,
          validFrom: null,
          validTo: null,
          when: day,
        }),
        refiled: false,
        speakerName: undefined,
        unmapped: false,
      })),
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
      appointments: [
        [tokyo, tokyoZone],
        [paris, "Europe/Paris"],
      ].map(([fact, zone]) => ({
        allDay: false,
        end: `${day} 10:00`,
        facts: [fact],
        place: null,
        start: `${day} 09:00`,
        timeGuessed: false,
        title: zone ?? "Tokyo",
        zone,
      })),
    });
    try {
      noteZones([{ from: ARRIVAL_AT, tz: "Europe/Paris" }]);
      agreed(`${day} 09:00`, ["whatsapp|m1"]);
      await syncAppointments(NOW);
      const original = events.get("ev1");
      if (!original) {
        throw new Error("missing arrival");
      }
      const originalId = original.props.lifeAppointment;
      original.props.lifeConfirmed = "yes";
      expect(original.from).toBe(`${day}T08:00:00.000Z`);
      noteZones([{ from: NOW.toISOString(), tz: "Asia/Tokyo" }]);
      setSystemTime(nightAt);
      await appointments();
      const night = readAppointments()?.appointments ?? [];
      expect(night).toHaveLength(2);
      const [other, same] = night;
      expect(originalId).toBe("apt_4c52f6f59883");
      expect(other?.id).toBe("apt_2e0b15099191");
      expect(same?.id).toBe(originalId);
      expect(await syncAppointments(nightAt)).toMatchObject({
        created: 1,
        removed: 0,
      });
      // While the night holds only Tokyo, its sheet must not borrow the Paris arrival's link.
      const file = readAppointments();
      if (!(file && other)) {
        throw new Error("missing nightly appointments");
      }
      await Bun.write(
        APPOINTMENTS,
        JSON.stringify({ ...file, appointments: [other] })
      );
      expect(
        await readAppointmentSheet(
          { appointment: other.id },
          { ...noReads, published: readPublishedMeeting },
          nightAt
        )
      ).toMatchObject({
        appointment: other.id,
        link: null,
        startsAt: `${day}T00:00:00.000Z`,
      });
      await Bun.write(APPOINTMENTS, JSON.stringify(file));
      const expired = new Date("2031-05-10T09:00:00Z");
      expect(await syncAppointments(expired)).toMatchObject({
        created: 0,
        removed: 0,
        updated: 0,
      });
      expect(events.get("ev1")).toMatchObject({
        from: `${day}T08:00:00.000Z`,
        props: { lifeAppointment: originalId, lifeConfirmed: "yes" },
        summary: "Europe/Paris",
      });
      expect(events.get("ev2")).toMatchObject({
        from: `${day}T00:00:00.000Z`,
        props: { lifeAppointment: other?.id },
      });
      expect(pushed).toHaveBeenCalledTimes(2);
    } finally {
      setSystemTime();
      reply.mockRestore();
      facts.mockRestore();
      people.mockRestore();
      writeWhole(ZONES, saved);
    }
  }
);
