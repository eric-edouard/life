import { expect, spyOn, test } from "bun:test";

import { z } from "zod";

import type { MatterView } from "../../memory/matters/matters";
import { byAsked } from "../../memory/needs-owner/owner-request-model";
import type { Episode } from "../../records/episode";
import type { Observation } from "../../records/observation";
import type { SourceEvent } from "../../records/source";
import { madeUpPartyOf } from "../../test-data/connector/mcp-phone-reads-fixture";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { madeBy } from "../../test-data/record-fixtures";

// A matter's thread (`<matter id>/thread`, `readMatterThread`), as the phone reads it through `fetch`.

const GRAN_PHONE = "+33600000001";
const CHAT = "33600000001@s.whatsapp.net";

const fact = (
  id: string,
  at: string,
  channel: "voice" | "whatsapp",
  ref: string
): Observation & {
  refiled: boolean;
  speakerName: string;
  unmapped: boolean;
} => ({
  area: null,
  at,
  confidence: 0.9,
  date: at.slice(0, 10),
  id,
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
  quote: `words of ${id}`,
  refiled: false,
  schemaVersion: 1,
  source: { channel, ref },
  speaker: "person:gran",
  speakerName: "Gran",
  subjects: [],
  text: `words of ${id}`,
  type: "promise",
  tz: "UTC",
  unit: "unit_000000000001",
  unmapped: false,
  validFrom: null,
  validTo: null,
  when: null,
});
const observations = [
  // Two facts of one message: one line.
  fact("obs_000000000001", "2026-10-03T10:00:00Z", "whatsapp", "M1"),
  fact("obs_000000000002", "2026-10-03T10:00:00Z", "whatsapp", "M1"),
  fact("obs_000000000003", "2026-10-04T10:06:00Z", "voice", "job-1:3@x"),
  // A message Life can't open now: its quote.
  fact("obs_000000000004", "2026-10-04T12:00:00Z", "whatsapp", "gone"),
  fact("obs_000000000005", "2026-10-05T08:00:00Z", "whatsapp", "C1"),
];
const episode: Episode = {
  copies: [],
  day: "2026-10-02",
  end: "2026-10-02 12:00",
  id: "ep_000000000001",
  importance: 2,
  madeBy,
  people: [],
  place: null,
  schemaVersion: 1,
  start: "2026-10-02 09:00",
  title: "At the watch shop",
  units: ["unit_000000000001"],
  what: "Dropped off Gran's watch.",
  within: null,
};
const step = (
  kind: "episode" | "promise" | "todo_item",
  ref: string,
  at: string,
  text = ""
) => ({
  at,
  day: at.slice(0, 10),
  kind,
  quote: text,
  ref,
  text,
});
const matter: MatterView = {
  areas: [],
  hasOwnOpenStep: false,
  id: "matter_aaaaaaaaaaaa",
  important: false,
  lifecycle: "open",
  name: "Mend Gran's watch",
  openSteps: [],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: [
    step("episode", episode.id, "2026-10-02T07:00:00Z"),
    ...observations.map((o) => step("promise", o.id, o.at)),
    step("todo_item", "entry_000000000001", "2026-10-06T09:00:00Z", "Call"),
  ],
  waitingOn: [],
  with: [],
};
const message = (
  id: string,
  at: string,
  over: Partial<SourceEvent> = {}
): SourceEvent => ({
  at,
  chat: CHAT,
  files: [],
  fromMe: false,
  id,
  sender: GRAN_PHONE,
  source: "whatsapp",
  text: "The watch is ready",
  ...over,
});
const events: Record<string, SourceEvent> = {
  C1: message("C1", "2026-10-05T08:00:00Z", {
    phoneCall: {
      history: { at: "2026-10-05T08:00:00Z", seconds: 90 },
      seconds: 90,
      video: false,
    },
    text: "",
  }),
  M1: message("M1", "2026-10-03T10:00:00Z"),
};

const ToolReply = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })).min(1),
  }),
});
const ThreadPage = z
  .object({
    matter: z.string().optional(),
    thread: z.array(z.object({ kind: z.string() }).loose()),
  })
  .loose();

test("a matter's thread: the lines its facts cite, its moments with their payments, its events and to-do items, in time order", async () => {
  const appointments = await import("../../memory/appointments/appointments");
  const refs = await import("../../memory/units/message-by-id");
  const matters = await import("../../memory/matters/matters");
  const payments = await import("../../memory/reads/payments");
  const who = await import("../../memory/people/read-people");
  const realPeople = await who.readPeople();
  const spies = [
    spyOn(matters, "readThreadBook").mockResolvedValue({
      book: [matter],
      records: {
        episodeOf: new Map([[episode.id, episode]]),
        episodes: [episode],
        isMailer: () => false,
        ledger: [],
        observations,
        refOf: (ref: string) => ref,
        retired: new Map(),
        todoItems: [],
      },
    }),
    spyOn(who, "readPeople").mockResolvedValue({
      ...realPeople,
      corrections: [],
      partyOf: madeUpPartyOf,
      resolve: (h: string) => (h === GRAN_PHONE ? "person:gran" : null),
    }),
    spyOn(refs, "readMessageById").mockImplementation(({ message: id }) => {
      const event = events[id];
      return event
        ? { event, found: true, kind: "message" }
        : { found: false, why: "gone" };
    }),
    spyOn(appointments, "readStoredAppointments").mockReturnValue({
      appointments: [
        {
          allDay: false,
          end: "2026-10-09 11:00",
          id: "apt_000000000001",
          observations: ["obs_000000000002"],
          place: null,
          start: "2026-10-09 10:00",
          timeGuessed: false,
          title: "Pick up the watch",
          zone: null,
        },
      ],
      built: "2026-10-09T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy,
      schemaVersion: 1,
    }),
    spyOn(payments, "placedOn").mockResolvedValue({
      list: [
        {
          day: "2026-10-02",
          episode,
          payment: {
            amount: -45,
            category: "Repairs",
            currency: "EUR",
            date: "2026-10-02",
            eur: -45,
            id: "pay-1",
            merchant: "Watch Shop",
            note: null,
            paidAt: "2026-10-02T11:00:00+02:00",
            spending: true,
          },
        },
      ],
    }),
  ];
  try {
    const read = async (id: string) => {
      const raw: unknown = (
        await rpc(await token(), "tools/call", {
          arguments: { id },
          name: "fetch",
        })
      ).json;
      return ToolReply.parse(raw).result.content[0]?.text ?? "";
    };
    const page = ThreadPage.parse(
      JSON.parse(await read("matter_aaaaaaaaaaaa/thread"))
    );
    expectWire("fetch_matter_thread", page);
    expect(page.thread.map((l) => l.kind)).toEqual([
      "moment",
      "payment",
      "message",
      "event",
      "voice",
      "quote",
      "call",
      "todo_item",
    ]);
    // A step's id finds its matter, as `read_matter` does; `before` pages back by whole days.
    const older = ThreadPage.parse(
      JSON.parse(await read("obs_000000000003/thread/before/2026-10-03"))
    );
    expect(older.matter).toBe("matter_aaaaaaaaaaaa");
    expect(older.thread.map((l) => l.kind)).toEqual(["moment", "payment"]);
    expect(await read("matter_bbbbbbbbbbbb/thread")).toContain(
      "(no matter matter_bbbbbbbbbbbb)"
    );
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("byAsked: in the order asked whatever the zone written, Life's guesses (no `at`) last", () => {
  const asked = [
    { at: null, ref: "guess" },
    { at: "2026-10-03T08:00:00-05:00", ref: "newer" },
    { at: "2026-10-03T10:00:00Z", ref: "older" },
  ];
  expect(asked.toSorted(byAsked).map((c) => c.ref)).toEqual([
    "older",
    "newer",
    "guess",
  ]);
});
