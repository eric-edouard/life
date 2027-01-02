import { expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { writeWhole } from "../../core/files";
import { readStoredAppointments } from "../../memory/appointments/appointments";
import { arrivalIdOf } from "../../memory/appointments/arrival-appointments";
import { readAppointmentSheet } from "../../memory/lookups/read-appointments";
import {
  APPOINTMENTS,
  readReplyPath,
  ZONES,
} from "../../memory/store/memory-paths";
import { noteZone, noteZones } from "../../memory/time/note-zones";
import {
  ARRIVAL_AT,
  agreed,
  events,
  fake,
  LATER_AT,
  NOW,
  noReads,
  pushed,
  readNightAppointments,
  useAppointmentCalendar as setupAppointmentCalendar,
  writeNightAppointments,
} from "../../test-data/appointments-calendar-test-harness";
import {
  readPublishedMeeting,
  removeAppointment,
  restoreAppointment,
  syncAppointments,
} from "./appointments-calendar";

setupAppointmentCalendar();

test("arrival-ids-without-legacy-recipe: an arrival keeps the one id `arrivalIdOf` gives it through the sync and the sheet, before and after a zone change", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2027-10-31";
  const at = `${day}T00:00:00.000Z`;
  const now = new Date(at);
  // At Berlin's fold: the one hour the old recipe read differently.
  const id = arrivalIdOf({
    allDay: false,
    end: `${day} 03:30`,
    start: `${day} 02:30`,
    zone: "Europe/Berlin",
  });
  const sheet = () =>
    readAppointmentSheet(
      { appointment: id },
      { ...noReads, published: readPublishedMeeting },
      now
    );
  try {
    agreed(
      `${day} 02:30`,
      ["whatsapp|m1"],
      at,
      "Europe/Berlin",
      `${day} 03:30`
    );
    expect(await syncAppointments(now)).toMatchObject({ created: 1 });
    expect([...events.values()].map((e) => e.props.lifeAppointment)).toEqual([
      id,
    ]);
    expect(await sheet()).toMatchObject({ appointment: id });
    await noteZone("Asia/Tokyo", now);
    expect(await syncAppointments(now)).toMatchObject({ created: 0 });
    expect([...events.values()].map((e) => e.props.lifeAppointment)).toEqual([
      id,
    ]);
    expect(await sheet()).toMatchObject({ appointment: id });
  } finally {
    writeWhole(ZONES, saved);
    rmSync(readReplyPath(at), { force: true });
  }
});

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
      // The night never creates one (his answer 4): the Tokyo meeting is one Life holds.
      await writeNightAppointments([
        {
          allDay: false,
          end: `${day} 10:00`,
          id: "apt_2e0b15099191",
          observations: [tokyo],
          place: null,
          start: `${day} 09:00`,
          timeGuessed: false,
          title: tokyoZone ?? "Tokyo",
          zone: tokyoZone ?? null,
        },
      ]);
      const night = await readNightAppointments(
        nightAt,
        (
          [
            [tokyo, tokyoZone],
            [paris, "Europe/Paris"],
          ] as const
        ).map(([fact, zone]) => ({
          allDay: false,
          end: `${day} 10:00`,
          observations: [fact],
          start: `${day} 09:00`,
          title: zone ?? "Tokyo",
          zone: zone ?? null,
        }))
      );
      expect(night).toHaveLength(2);
      const [other, same] = night;
      expect(originalId).toBe("apt_4c52f6f59883");
      expect(await syncAppointments(nightAt)).toMatchObject({
        created: 1,
        removed: 0,
      });
      expect(events.get("ev1")?.from).toBe(`${day}T08:00:00.000Z`);
      expect(other?.id).toBe("apt_2e0b15099191");
      expect(same?.id).toBe(originalId);
      // While the night holds only Tokyo, its sheet must not borrow the Paris arrival's link.
      const file = readStoredAppointments();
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
        props: { lifeAppointment: other.id },
      });
      expect(pushed).toHaveBeenCalledTimes(2);
    } finally {
      writeWhole(ZONES, saved);
    }
  }
);

test.each(["UTC", "Pacific/Marquesas"])(
  "at 09:30Z a verified extension to 11:00Z updates its confirmed event in %s",
  async (zone) => {
    const saved = readFileSync(ZONES, "utf8");
    const day = "2031-04-15";
    const start = `${day} 08:00`;
    const now = new Date(`${day}T09:30:00Z`);
    try {
      noteZones([{ from: ARRIVAL_AT, tz: zone }]);
      const venue = zone === "UTC" ? null : "UTC";
      agreed(start, ["whatsapp|m1"], ARRIVAL_AT, venue, `${day} 09:00`);
      await syncAppointments(NOW);
      const original = events.get("ev1");
      if (!original) {
        throw new Error("missing arrival");
      }
      original.props.lifeConfirmed = "yes";
      expect(original.to).toBe(`${day}T09:00:00.000Z`);
      agreed(start, ["whatsapp|m2"], LATER_AT, venue, `${day} 11:00`);
      // In the Marquesas the listing begins at 09:30Z, after the original end.
      expect(await syncAppointments(now)).toMatchObject({
        created: 0,
        removed: 0,
        updated: 1,
      });
      expect(events.get("ev1")).toMatchObject({
        from: `${day}T08:00:00.000Z`,
        props: {
          lifeAppointment: original.props.lifeAppointment,
          lifeConfirmed: "yes",
        },
        to: `${day}T11:00:00.000Z`,
      });
      expect(await syncAppointments(now)).toMatchObject({
        created: 0,
        updated: 0,
      });
      expect(
        await readAppointmentSheet(
          { appointment: original.props.lifeAppointment },
          { ...noReads, published: readPublishedMeeting },
          now
        )
      ).toMatchObject({ endsAt: `${day}T11:00:00.000Z` });
      expect(pushed).toHaveBeenCalledTimes(1);
    } finally {
      writeWhole(ZONES, saved);
    }
  }
);

test.each([
  ["Tokyo", "Asia/Tokyo"],
  ["an unzoned day", null],
] as const)(
  "outside the reply window, the night and watcher distinguish the Paris all-day event from %s",
  async (_, otherZone) => {
    const day = "2031-07-01";
    const now = new Date("2031-04-15T09:30:00Z");
    const zones = [otherZone, "Europe/Paris"];
    for (const zone of zones) {
      agreed(day, ["whatsapp|m1"], ARRIVAL_AT, zone);
    }
    await syncAppointments(NOW);
    const other = events.get("ev1")?.props.lifeAppointment;
    const paris = events.get("ev2")?.props.lifeAppointment;
    if (
      other === undefined ||
      other === "" ||
      paris === undefined ||
      paris === ""
    ) {
      throw new Error("missing all-day arrivals");
    }
    const night = zones.toReversed().map((zone, i) => ({
      allDay: true,
      end: day,
      id: `apt_00000000000${i}`,
      observations: [`obs_00000000000${i}`],
      place: null,
      start: day,
      timeGuessed: false,
      title: zone ?? "Local day",
      zone,
    }));
    const checked = await readNightAppointments(now, night);
    // The watcher can run before the night has taken over the arrival IDs.
    await writeNightAppointments(night);
    expect(await syncAppointments(now)).toMatchObject({
      created: 0,
      removed: 0,
      updated: 2,
    });
    expect(await syncAppointments(now)).toMatchObject({
      created: 0,
      removed: 0,
      updated: 0,
    });
    expect(checked.map((a) => a.id)).toEqual([paris, other]);
    await Promise.all(
      zones.map(async (zone, i) => {
        const title = zone ?? "Local day";
        const event = events.get(`ev${i + 1}`);
        expect(event).toMatchObject({
          allDay: true,
          from: day,
          summary: `(Life) ${title}`,
          to: "2031-07-02",
        });
        expect(
          await readAppointmentSheet(
            { appointment: event?.props.lifeAppointment },
            { ...noReads, published: readPublishedMeeting },
            now
          )
        ).toMatchObject({
          allDay: true,
          endsAt: "2031-07-02",
          startsAt: day,
          title,
        });
      })
    );
    expect(pushed).toHaveBeenCalledTimes(2);
  }
);

test.each(["unlisted", "refused", "recent refusal"] as const)(
  "the night and watcher keep the %s Paris occurrence when one message also names a Lagos meeting",
  async (state) => {
    const saved = readFileSync(ZONES, "utf8");
    const day = "2033-07-01";
    const later = new Date(
      state === "recent refusal"
        ? "2031-03-14T09:00:00Z"
        : "2031-04-15T09:00:00Z"
    );
    const lookup = spyOn(fake, "read");
    try {
      noteZones([{ from: ARRIVAL_AT, tz: "Europe/Paris" }]);
      agreed(`${day} 09:00`, ["whatsapp|m1"]);
      await syncAppointments(NOW);
      const original = events.get("ev1");
      const id = original?.props.lifeAppointment;
      if (!original || id === undefined || id === "") {
        throw new Error("missing Paris event");
      }
      original.props.lifeConfirmed = "yes";
      const removal =
        state === "unlisted" ? null : await removeAppointment(id, NOW);
      expect(removal).toEqual(
        state === "unlisted" ? null : { result: "removed" }
      );
      noteZones([{ from: "2031-03-11T00:00:00Z", tz: "Africa/Lagos" }]);
      const readings = [null, "Europe/Paris"].map((zone, i) => ({
        allDay: false,
        end: `${day} 10:00`,
        observations: [`obs_00000000000${i}`],
        start: `${day} 09:00`,
        title: zone ?? "Lagos",
        zone,
      }));
      let unlistedCheck: {
        badId: unknown[];
        eventsSize: number;
        inputs: string | undefined;
        offline: unknown[];
      } | null = null;
      if (state === "unlisted") {
        // Neither a transient read nor a provider ID carrying a different Life id proves an occurrence.
        await writeNightAppointments([]);
        lookup.mockRejectedValueOnce(new Error("temporarily offline"));
        const offline = await readNightAppointments(later, readings);
        original.props.lifeAppointment = "apt_0000000000ff";
        const badId = await readNightAppointments(later, readings);
        original.props.lifeAppointment = id;
        unlistedCheck = {
          badId,
          eventsSize: events.size,
          inputs: readStoredAppointments()?.inputs,
          offline,
        };
      }
      expect(unlistedCheck).toEqual(
        state === "unlisted"
          ? { badId: [], eventsSize: 1, inputs: "i", offline: [] }
          : null
      );
      // The night never creates one (his answer 4): the Lagos meeting is one Life holds.
      await writeNightAppointments([
        {
          allDay: false,
          end: `${day} 10:00`,
          id: "apt_00000000001a",
          observations: ["obs_000000000000"],
          place: null,
          start: `${day} 09:00`,
          timeGuessed: false,
          title: "Lagos",
          zone: null,
        },
      ]);
      lookup.mockClear();
      const night = await readNightAppointments(later, readings);
      const sync = await syncAppointments(later);
      expect({
        created: sync?.created,
        starts: [...events.values()].map((e) => e.from),
      }).toEqual({
        created: 1,
        starts: [
          ...(state === "unlisted" ? [`${day}T07:00:00.000Z`] : []),
          `${day}T08:00:00.000Z`,
        ],
      });
      expect(night).toHaveLength(2);
      expect(night[0]?.id).not.toBe(id);
      expect(night[1]?.id).toBe(id);
      expect(lookup.mock.calls.map(([event]) => event)).toEqual(
        state === "unlisted" ? ["ev1", "ev1"] : []
      );
      expect(pushed).toHaveBeenCalledTimes(2);
      expect(await syncAppointments(later)).toMatchObject({
        created: 0,
        removed: 0,
        updated: 0,
      });
      const finalEvent = events.get("ev1");
      expect(
        state === "unlisted"
          ? {
              lifeAppointment: finalEvent?.props.lifeAppointment,
              lifeConfirmed: finalEvent?.props.lifeConfirmed,
              summary: finalEvent?.summary,
            }
          : null
      ).toEqual(
        state === "unlisted"
          ? {
              lifeAppointment: id,
              lifeConfirmed: "yes",
              summary: "Europe/Paris",
            }
          : null
      );
    } finally {
      lookup.mockRestore();
      writeWhole(ZONES, saved);
    }
  }
);

test("the expired Paris arrival keeps its provider event when the cited instant is read in UTC", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const day = "2033-07-01";
  const later = new Date("2031-04-15T09:00:00Z");
  const lookup = spyOn(fake, "read");
  try {
    noteZones([{ from: ARRIVAL_AT, tz: "Europe/Paris" }]);
    agreed(`${day} 09:00`, ["whatsapp|m1"]);
    for (let d = 1; d <= 24; d += 1) {
      agreed(`2033-08-${String(d).padStart(2, "0")}`, ["whatsapp|m1"]);
    }
    await syncAppointments(NOW);
    const before = [...events.keys()];
    expect(before).toHaveLength(25);
    lookup.mockClear();
    const id = events.get("ev1")?.props.lifeAppointment;
    const night = await readNightAppointments(later, [
      {
        allDay: false,
        end: `${day} 08:00`,
        observations: ["obs_000000000013"],
        start: `${day} 07:00`,
        title: "Call",
        zone: "UTC",
      },
    ]);
    expect(await syncAppointments(later)).toMatchObject({
      created: 0,
      updated: 1,
    });
    expect(night[0]?.id).toBe(id);
    expect([...events.keys()]).toEqual(before);
    expect(lookup.mock.calls.map(([event]) => event)).toEqual(["ev1", "ev1"]);
  } finally {
    lookup.mockRestore();
    writeWhole(ZONES, saved);
  }
});

test.each([
  ["America/New_York", "2027-03-14", "07:30"],
  ["Europe/Berlin", "2027-10-31", "00:30"],
])(
  "a new %s appointment uses compatible civil bounds on the calendar and sheet",
  async (zone, day, utc) => {
    const at = `${day}T00:00:00.000Z`;
    const now = new Date(at);
    try {
      agreed(`${day} 02:30`, ["whatsapp|m1"], at, zone);
      await syncAppointments(now);
      const from = `${day}T${utc}:00.000Z`;
      const to = new Date(Date.parse(from) + 3_600_000).toISOString();
      const id = events.get("ev1")?.props.lifeAppointment;
      expect(id).toBeDefined();
      expect(events.get("ev1")).toMatchObject({
        from,
        props: { lifeAppointment: id },
        to,
      });
      expect(
        await readAppointmentSheet(
          { appointment: id },
          { ...noReads, published: readPublishedMeeting },
          now
        )
      ).toMatchObject({ endsAt: to, startsAt: from });
    } finally {
      rmSync(readReplyPath(at), { force: true });
    }
  }
);
