import { afterEach, beforeEach, spyOn } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { setSettings, settings } from "../core/settings";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
  readReplyPath,
} from "../memory/memory-files";
import { READS, storeReply } from "../memory/read-replies";
import type { People } from "../memory/who";
import type { Appointment } from "../records/appointment";
import type { ReadReply } from "../records/read-reply";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as sourceCalendar from "../sources/google-calendar-events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as push from "../sources/voice-server-push";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as google from "./google-calendar";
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
    props: Record<string, string>;
    summary?: string;
  }
>;
let made = 0;
/** The sheet's reads with nothing to open: its own fields only. */
export const noReads = {
  book: () => Promise.resolve([]),
  message: () => null,
  people: () => Promise.resolve({} as People),
};
function fakeEvent(id: string) {
  const e = events.get(id);
  return e
    ? {
        end: e.allDay ? { date: e.to } : { dateTime: e.to },
        extendedProperties: { private: e.props },
        id,
        start: e.allDay ? { date: e.from } : { dateTime: e.from },
      }
    : null;
}
export const fake = {
  create: (
    f: {
      allDay: boolean;
      busy: boolean;
      from: string;
      to: string;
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
  read: (id: string) => Promise.resolve(fakeEvent(id)),
  remove: (id: string) => {
    events.delete(id);
    return Promise.resolve();
  },
  update: (
    id: string,
    f: { allDay: boolean; busy: boolean; description: string },
    props: Record<string, string>
  ) => {
    events.set(id, { ...f, props });
    updates.push({ id, ...f });
    return Promise.resolve();
  },
};
const was = settings().appointmentsCalendar;
const nightFile = existsSync(APPOINTMENTS)
  ? readFileSync(APPOINTMENTS, "utf8")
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
  end = start.replace("10:00", "11:00")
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
      unit: "unit_0000000000aa",
    } as ReadReply,
    at
  );
export const writeNightAppointments = (appointments: Appointment[]) =>
  Bun.write(
    APPOINTMENTS,
    JSON.stringify({
      appointments,
      built: ARRIVAL_AT,
      inputs: "i",
      madeBy: { model: "m", prompt: "p", run: "r" },
      schemaVersion: 1,
    })
  );
const clean = () => {
  rmSync(APPOINTMENT_EVENTS, { force: true });
  rmSync(readReplyPath(ARRIVAL_AT), { force: true });
  rmSync(readReplyPath(LATER_AT), { force: true });
  rmSync(APPOINTMENTS, { force: true });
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
    calendar = spyOn(google, "googleCalendar").mockReturnValue(
      fake as unknown as google.GoogleCalendar
    );
    listing = spyOn(sourceCalendar, "readCalendarEvents").mockImplementation(
      async (_calendar, _account, from, to) =>
        [...events].flatMap(([id, e]) => {
          const event = fakeEvent(id);
          return event &&
            (!e.from || Date.parse(e.from) < Date.parse(to)) &&
            (!e.to || Date.parse(e.to) > Date.parse(from))
            ? [event]
            : [];
        })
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
      Bun.write(APPOINTMENTS, nightFile);
    }
  });
}
