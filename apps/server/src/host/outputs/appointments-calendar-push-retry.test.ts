import { describe, expect, spyOn, test } from "bun:test";

import { pushIdOf } from "../../core/push-id";
import { setSettings } from "../../core/settings";
import { readAppointmentEvents } from "../../memory/appointments/appointments";
import type { Appointment } from "../../records/appointment";
import {
  agreed,
  events,
  fake,
  NOW,
  pushed,
  updates,
  useAppointmentCalendar as setupAppointmentCalendar,
  writeNightAppointments,
} from "../../test-data/appointments-calendar-test-harness";
import { removeAppointment, syncAppointments } from "./appointments-calendar";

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

const lastOp = (id: string) =>
  readAppointmentEvents().byAppointment.get(id)?.op;

const HALF_HOUR_MS = 1_800_000;
const FULL_HOUR_MS = 3_600_000;
const FULL_DAY_MS = 86_400_000;
const EXPECTED_THREE_CALLS = 3;

describe("appointment push bounded retry", (): void => {
  test("a failed calendar.added push retries on the next sync until accepted, drops after a day, and skips removed appointments", async (): Promise<void> => {
    const first = appointment({
      end: "2031-03-12 10:00",
      id: "apt_0000000000aa",
      start: "2031-03-12 09:00",
    });
    await writeNightAppointments([first]);
    pushed.mockResolvedValueOnce(false);
    expect(await syncAppointments(NOW)).toMatchObject({ created: 1 });
    expect(pushed).toHaveBeenCalledTimes(1);

    // Next sync 30 minutes later: appointment already exists (created: 0), yet its failed push retries and clears.
    pushed.mockResolvedValueOnce(true);
    const later30m: Date = new Date(NOW.getTime() + HALF_HOUR_MS);
    expect(await syncAppointments(later30m)).toMatchObject({ created: 0 });
    expect(pushed).toHaveBeenCalledTimes(2);
    expect(pushed.mock.calls[1]?.[0]).toStrictEqual({
      kind: "calendar.added",
      level: "passive",
      pushId: pushIdOf("apt_0000000000aa"),
    });

    // Once accepted, subsequent syncs never push it again.
    await syncAppointments(new Date(NOW.getTime() + FULL_HOUR_MS));
    expect(pushed).toHaveBeenCalledTimes(2);

    // A second appointment whose push stays failing expires after a day.
    const stale = appointment({
      end: "2031-03-15 11:00",
      id: "apt_0000000000bb",
      start: "2031-03-15 10:00",
    });
    await writeNightAppointments([first, stale]);
    pushed.mockResolvedValue(false);
    await syncAppointments(NOW);
    expect(pushed).toHaveBeenCalledTimes(EXPECTED_THREE_CALLS);

    pushed.mockResolvedValue(true);
    await syncAppointments(new Date(NOW.getTime() + FULL_DAY_MS));
    expect(pushed).toHaveBeenCalledTimes(EXPECTED_THREE_CALLS);
  });
});

describe("appointment push under Only what I ask", (): void => {
  test("none goes, nor later one that waited to be tried again; the appointment is still written", async (): Promise<void> => {
    const [first, second] = ["aa", "bb"].map((n, i) =>
      appointment({
        end: `2031-04-1${i} 10:00`,
        id: `apt_0000000001${n}`,
        start: `2031-04-1${i} 09:00`,
      })
    );
    if (!(first && second)) {
      throw new Error("two appointments");
    }
    const before = pushed.mock.calls.length;
    try {
      await writeNightAppointments([first]);
      pushed.mockResolvedValueOnce(false);
      await syncAppointments(NOW);
      expect(pushed).toHaveBeenCalledTimes(before + 1);
      setSettings({ preferences: { minInterruptImpact: "asked" } });
      await writeNightAppointments([first, second]);
      expect(await syncAppointments(NOW)).toMatchObject({ created: 1 });
      setSettings({ preferences: {} });
      await syncAppointments(NOW);
      expect(pushed).toHaveBeenCalledTimes(before + 1);
    } finally {
      setSettings({ preferences: {} });
    }
  });
});

describe("appointment push after a refused create", (): void => {
  test("a create Google refuses keeps the push of the appointment created before it", async (): Promise<void> => {
    const day = { end: "2031-03-12 10:00", start: "2031-03-12 09:00" };
    await writeNightAppointments([
      appointment({ ...day, id: "apt_0000000000aa" }),
      appointment({ ...day, id: "apt_0000000000bb" }),
    ]);
    const { create } = fake;
    const creating = spyOn(fake, "create")
      .mockRejectedValue(new Error("gog calendar create: offline"))
      .mockImplementationOnce(create);
    try {
      await expect(syncAppointments(NOW)).rejects.toThrow("offline");
    } finally {
      creating.mockRestore();
    }
    const [taken] = [...events.values()];
    expect(pushed.mock.calls.map(([p]) => p)).toStrictEqual([
      {
        kind: "calendar.added",
        level: "passive",
        pushId: pushIdOf(taken?.props.lifeAppointment ?? ""),
      },
    ]);
  });
});

for (const scenario of [
  "exact",
  "duplicate",
  "foreign",
  "edited",
  "recurring",
]) {
  test(`lost create response: ${scenario} occurrence`, async () => {
    agreed("2031-03-12 10:00", ["whatsapp|m1"]);
    const { create } = fake;
    const lost = spyOn(fake, "create").mockImplementationOnce(async (f, p) => {
      await create(f, p);
      throw new Error("lost answer");
    });
    try {
      await expect(syncAppointments(NOW)).rejects.toThrow("lost answer");
    } finally {
      lost.mockRestore();
    }
    const e = events.get("ev1");
    const id = e?.props.lifeAppointment;
    if (!e || id === undefined) {
      throw new Error("missing provider event");
    }
    if (scenario === "duplicate") {
      events.set("copy", e);
    }
    if (scenario === "foreign") {
      e.props.lifeOutput = "decision";
    }
    if (scenario === "edited") {
      e.from = "2031-03-12T01:00:00Z";
    }
    if (scenario === "recurring") {
      Object.assign(e, { recurringEventId: "series" });
    }
    await syncAppointments(NOW);
    await syncAppointments(NOW);
    expect(events.size).toBe(scenario === "duplicate" ? 2 : 1);
    expect(updates).toHaveLength(0);
    expect(lastOp(id)).toBe(scenario === "exact" ? "created" : undefined);
    expect(pushed).toHaveBeenCalledTimes(scenario === "exact" ? 1 : 0);
    if (scenario !== "exact") {
      return;
    }
    expect(await removeAppointment(id, NOW)).toEqual({ result: "removed" });
    await syncAppointments(NOW);
    expect(events.size).toBe(0);
    expect(lastOp(id)).toBe("refused");
  });
}
