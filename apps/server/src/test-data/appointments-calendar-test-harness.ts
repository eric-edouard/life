import "./only-in-tests";
import { afterEach, beforeEach, setSystemTime, spyOn } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { setSettings, settings } from "../core/settings";
import { UNSENT_APPOINTMENT_PUSHES } from "../host/outputs/appointments-calendar";
import * as google from "../host/outputs/google-calendar";
import { readStoredAppointments } from "../memory/appointments/appointments";
import { appointments } from "../memory/appointments/build-appointments";
import { readPeople } from "../memory/people/read-people";
import { READS } from "../memory/people/read-replies";
import { storeReply } from "../memory/people/store-reply";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
  readReplyPath,
} from "../memory/store/memory-paths";
import * as push from "../phone-push/voice-server-push";
import type { Appointment } from "../records/appointment";
import { Observation } from "../records/observation";
import * as sourceCalendar from "../sources/calendar/google-calendar-events";
// The arrival path on made-up data: a fake calendar, made-up replies, nothing reaches Google or a phone.
export const NOW = new Date("2031-03-10T09:00:00Z");
export const ARRIVAL_AT = "2031-03-10T08:00:00.000Z";
export const LATER_AT = "2031-04-01T08:00:00.000Z";
export let events: Map<
  string,
  {
    allDay: boolean;
    from?: string;
    to?: string;
    busy?: boolean;
    recurringEventId?: string;
    /** Fields he changed that Life never writes, as Google returns them. */
    changed?: Record<string, unknown>;
    props: Record<string, string>;
    summary?: string;
  }
>;
let made = 0;
/** The sheet's reads with nothing to open: its own fields only. */
export const noReads = {
  book: () => Promise.resolve([]),
  message: () => null,
  people: () => readPeople(),
};
/** The fields Life wrote, as Google gives them back. */
const asGoogleKeeps = (e: {
  busy?: boolean;
  description?: string;
  location?: string | null;
  reminders?: string[];
  summary?: string;
}) => ({
  description: e.description,
  location: e.location ?? undefined,
  // As gog gives them: a false `useDefault` is left out.
  reminders: {
    overrides: e.reminders?.map((r) => ({
      method: "popup",
      minutes: Number.parseInt(r.split(":")[1] ?? "", 10),
    })),
  },
  summary: e.summary,
  transparency: e.busy === true ? undefined : "transparent",
});
function fakeEvent(
  id: string
): (sourceCalendar.CalendarEvent & { recurringEventId?: string }) | null {
  const e = events.get(id);
  return e
    ? {
        end: e.allDay ? { date: e.to } : { dateTime: e.to },
        extendedProperties: { private: e.props },
        id,
        ...asGoogleKeeps(e),
        ...e.changed,
        ...(e.recurringEventId === undefined
          ? {}
          : { recurringEventId: e.recurringEventId }),
        start: e.allDay ? { date: e.from } : { dateTime: e.from },
      }
    : null;
}
const readFake = (id: string) => Promise.resolve(fakeEvent(id));
const removeFake = (id: string) => {
  events.delete(id);
  return Promise.resolve();
};
// Capture the ownership check before the factory spy starts returning this fake.
const calendarMethods = google.googleCalendar("", "");
export const fake = {
  create: (
    f: Omit<Parameters<google.GoogleCalendar["create"]>[0], "summary"> & {
      summary?: string;
    },
    props: Record<string, string>
  ) => {
    made += 1;
    const id = `ev${made}`;
    events.set(id, {
      ...f,
      props,
      summary: f.summary,
    });
    return Promise.resolve(id);
  },
  list: () => Promise.resolve([]),
  read: readFake,
  remove: removeFake,
  removeOwned: (
    id: string,
    expected: Parameters<google.GoogleCalendar["removeOwned"]>[1]
  ) =>
    calendarMethods.removeOwned.call(
      { read: readFake, remove: removeFake },
      id,
      expected
    ),
  retag: (id: string, props: Record<string, string>) => {
    const existing = events.get(id);
    if (existing) {
      events.set(id, { ...existing, props });
    }
    return Promise.resolve();
  },
  update: (
    id: string,
    f: Parameters<google.GoogleCalendar["update"]>[1],
    props: Record<string, string>
  ) => {
    events.set(id, { ...f, props });
    updates.push({ id, ...f });
    return Promise.resolve();
  },
} satisfies google.GoogleCalendar;
const was = settings().appointmentsCalendar;
const nightFile = existsSync(APPOINTMENTS)
  ? readFileSync(APPOINTMENTS, "utf-8")
  : null;
export let updates: { busy: boolean; description: string; id: string }[] = [];
export let calendar: ReturnType<typeof spyOn<typeof google, "googleCalendar">>;
let listing: ReturnType<
  typeof spyOn<typeof sourceCalendar, "readCalendarEvents">
>;
let byId: ReturnType<typeof spyOn<typeof sourceCalendar, "readCalendarEvent">>;
export let pushed: ReturnType<typeof spyOn<typeof push, "notifyPhone">>;
export const agreed = (
  start: string,
  messages: string[],
  at = ARRIVAL_AT,
  zone: string | null = null,
  end = start.replace("10:00", "11:00"),
  unit = "unit_0000000000aa"
) =>
  storeReply(
    {
      at,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: READS.arrival_appointment.prompt,
        run: "r1",
      },
      messages,
      promptDigest: "0123456789abcdef",
      read: "arrival_appointment",
      reply: {
        agreed: true,
        allDay: !start.includes(" "),
        end,
        link: "https://meet.example.com/kit-lou",
        people: ["Kit"],
        place: null,
        quote: "see you then",
        start,
        title: "Coffee with Kit",
        zone,
      },
      schemaVersion: 1,
      starts: [0],
      unit,
    },
    at
  );
export const writeNightAppointments = (list: Appointment[]) =>
  Bun.write(
    APPOINTMENTS,
    JSON.stringify({
      appointments: list,
      built: ARRIVAL_AT,
      inputs: "i",
      madeBy: { model: "m", prompt: "p", run: "r" },
      schemaVersion: 1,
    })
  );
const clean = (): void => {
  for (const file of [
    APPOINTMENT_EVENTS,
    UNSENT_APPOINTMENT_PUSHES,
    readReplyPath(ARRIVAL_AT),
    readReplyPath(LATER_AT),
    APPOINTMENTS,
  ]) {
    rmSync(file, { force: true });
  }
};
export function useAppointmentCalendar() {
  beforeEach(() => {
    clean();
    events = new Map();
    made = 0;
    updates = [];
    setSettings({
      appointmentsCalendar: { account: "a@example.com", calendar: "cal" },
    });
    calendar = spyOn(google, "googleCalendar").mockReturnValue(fake);
    listing = spyOn(sourceCalendar, "readCalendarEvents").mockImplementation(
      (_calendar, _account, from, to) =>
        Promise.resolve(
          [...events].flatMap(([id, e]) => {
            const event = fakeEvent(id);
            return event &&
              (e.from === undefined ||
                e.from === "" ||
                Date.parse(e.from) < Date.parse(to)) &&
              (e.to === undefined ||
                e.to === "" ||
                Date.parse(e.to) > Date.parse(from))
              ? [event]
              : [];
          })
        )
    );
    byId = spyOn(sourceCalendar, "readCalendarEvent").mockImplementation(
      (_calendar, _account, id) => fake.read(id)
    );
    pushed = spyOn(push, "notifyPhone").mockResolvedValue(true);
  });
  afterEach(() => {
    calendar.mockRestore();
    listing.mockRestore();
    byId.mockRestore();
    pushed.mockRestore();
    setSettings({ appointmentsCalendar: was });
    clean();
    if (nightFile !== null) {
      writeFileSync(APPOINTMENTS, nightFile);
    }
  });
}

export type NightReading = Pick<
  Appointment,
  "start" | "end" | "allDay" | "zone" | "title" | "observations"
> & { ref?: string; when?: string };

/** Runs the nightly appointments step against stubbed observations and model readings. */
export async function readNightAppointments(
  at: Date,
  readings: NightReading[]
) {
  const unit = "unit_0000000000aa";
  const who = await import("../memory/people/read-people");
  const reads = await import("../memory/index/memory-reads");
  const basePeople = await readPeople();
  const people = spyOn(who, "readPeople").mockResolvedValue(basePeople);
  const facts = spyOn(reads, "readObservationsAhead").mockResolvedValue({
    all: [],
    byUnit: new Map(),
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
      deleted: {
        cuts: new Map(),
        deletedAt: new Map(),
        hidden: new Map(),
        oldHashes: new Set(),
        refs: new Set(),
      },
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
    return readStoredAppointments()?.appointments ?? [];
  } finally {
    setSystemTime();
    reply.mockRestore();
    facts.mockRestore();
    people.mockRestore();
  }
}
