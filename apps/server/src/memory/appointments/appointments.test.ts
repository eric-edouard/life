import { expect, test } from "bun:test";

import type { Appointment } from "../../records/appointment";
import { Appointments } from "../../records/appointment";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import type { Observation } from "../../records/observation";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import { READS } from "../people/read-replies";
import {
  arrivalAppointmentsOf,
  arrivalIdOf,
  checkedAppointmentReply,
  isSameMeeting,
  meetingKeyOf,
} from "./arrival-appointments";
import {
  appointmentReadingsOf,
  arrivalsCitedBy,
  heldIdsOf,
  observationsAheadOf,
  checkedAppointments as projectAppointments,
} from "./build-appointments";

const checkedAppointments = (
  answer: unknown,
  inputs: Parameters<typeof projectAppointments>[1]
) => projectAppointments(appointmentReadingsOf(answer, inputs), inputs);

const UNIT = "unit_000000000001";
const fact = (id: string, over: Partial<Observation> = {}): Observation => ({
  area: null,
  at: "2026-11-08T10:00:00.000Z",
  confidence: 1,
  date: "2026-11-08",
  id,
  importance: 2,
  madeBy: {
    engine: "codex",
    model: "m",
    prompt: "p",
    run: "r1",
    unitHash: "h",
  },
  modality: "plan",
  quote: "q",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: `m:${id}` },
  speaker: "person:me",
  subjects: [],
  text: "t",
  type: "promise",
  tz: "UTC",
  unit: UNIT,
  validFrom: null,
  validTo: null,
  when: null,
  ...over,
});
const statusInputs = (retired: string[] = []): ObservationStatusInputs => ({
  corrections: [],
  live: new Set([UNIT]),
  retired: new Map(
    retired.map((id) => [
      id,
      {
        at: "2026-11-08T10:00:00.000Z",
        by: "obs_ffffffffffff",
        observation: id,
        schemaVersion: 1 as const,
        validTo: "2026-11-08",
        why: null,
      },
    ])
  ),
  standing: new Map(),
});

test("the step reads what is ahead (plans and facts, never a hypothesis), recent undated plans, and what a held appointment cites", () => {
  const facts = [
    fact("obs_000000000001", { when: "2026-11-11" }),
    fact("obs_000000000002", { when: "2026-11-01" }),
    fact("obs_000000000003", { date: "2026-11-03" }),
    fact("obs_000000000004", { date: "2026-09-01" }),
    fact("obs_000000000005", { date: "2026-09-01" }),
    fact("obs_000000000006", { modality: "fact", when: "2026-11-20" }),
    fact("obs_000000000007", { when: "2026-11-20" }),
    fact("obs_000000000009", { modality: "conditional", when: "2026-11-20" }),
    fact("obs_00000000000a", { date: "2026-11-03", modality: "fact" }),
  ];
  const read = observationsAheadOf(
    facts,
    statusInputs(["obs_000000000007"]),
    "2026-11-08",
    new Set(["obs_000000000005"])
  );
  expect(read.map((o) => o.id)).toEqual([
    "obs_000000000001",
    "obs_000000000003",
    "obs_000000000005",
    "obs_000000000006",
  ]);
});

const ctx = {
  held: [
    {
      allDay: false,
      end: "2026-11-11 17:00",
      id: "apt_000000000001",
      observations: ["obs_000000000001"],
      place: null,
      start: "2026-11-11 16:00",
      timeGuessed: true,
      title: "Clinic",
      zone: null,
    },
  ] as Appointment[],
  refused: [["obs_00000000000f"]],
  replacedBy: (f: string) =>
    f === "obs_00000000000c" ? "obs_00000000000d" : undefined,
  shown: new Set(["obs_000000000001", "obs_000000000002", "obs_00000000000f"]),
  today: "2026-11-08",
};
const reply = (over: Record<string, unknown>) => ({
  allDay: false,
  end: "2026-11-11 17:00",
  facts: ["obs_000000000001"],
  place: "The clinic",
  start: "2026-11-11 16:00",
  timeGuessed: false,
  title: "Session at the clinic",
  ...over,
});

// night-never-creates, apt_2100fb185ed0, apt_dc2b894196be (his answer 4): the night keeps or moves an appointment Life
// holds or found from messages; a reading of facts alone (a conditional plan, a week) makes none, and no time is guessed.
test("case night-never-creates: a reply keeps only appointments on facts it was shown with a held id; a new reading goes", () => {
  const { appointments, invalid } = checkedAppointments(
    {
      appointments: [
        reply({ timeGuessed: true }),
        reply({
          allDay: true,
          end: "2026-11-19",
          facts: ["obs_000000000002"],
          start: "2026-11-17",
          title: "Trip to the north",
        }),
        // A fact it was not shown, a refused fact, an ended one, a timed one written as days, and garbage.
        reply({ facts: ["obs_000000000009"] }),
        reply({ facts: ["obs_00000000000f"] }),
        reply({ end: "2026-11-07 17:00", start: "2026-11-07 16:00" }),
        reply({ end: "2026-11-11", start: "2026-11-11" }),
        "dinner",
      ],
    },
    ctx
  );
  expect(invalid).toBe(5);
  expect(appointments).toHaveLength(1);
  expect(appointments[0]).toMatchObject({
    id: "apt_000000000001",
    timeGuessed: false,
  });
  expect(
    checkedAppointments({ appointments: [reply({})] }, { ...ctx, held: [] })
      .appointments
  ).toEqual([]);
});

test("code keeps the ids: a held one goes to the reading most like it, once; the others go", () => {
  const { appointments, invalid } = checkedAppointments(
    {
      appointments: [
        reply({
          facts: ["obs_000000000001", "obs_000000000002"],
          title: "Trip",
        }),
        // A place written empty is no place, never a file that no longer reads.
        reply({ place: "" }),
        // The same facts twice count once.
        reply({ title: "Again" }),
      ],
    },
    ctx
  );
  expect(invalid).toBe(1);
  expect(appointments.map((a) => [a.title, a.id])).toEqual([
    ["Session at the clinic", "apt_000000000001"],
  ]);
  expect(appointments[0]?.place).toBeNull();
  expect(() =>
    Appointments.shape.appointments.parse(appointments)
  ).not.toThrow();
});

test("a held appointment whose fact a newer one replaced keeps its id on a reading of the newer", () => {
  expect(
    heldIdsOf(
      [["obs_00000000000d"]],
      [{ facts: ["obs_00000000000d"], id: "apt_000000000009" }]
    )
  ).toEqual(["apt_000000000009"]);
  const { appointments } = checkedAppointments(
    { appointments: [reply({ facts: ["obs_00000000000d"] })] },
    {
      ...ctx,
      held: ctx.held[0]
        ? [{ ...ctx.held[0], observations: ["obs_00000000000c"] }]
        : [],
      shown: new Set(["obs_00000000000d"]),
    }
  );
  expect(appointments.map((a) => a.id)).toEqual(["apt_000000000001"]);
});

test("a held appointment the reply forgets stays while its facts hold and it has not ended", () => {
  const forgot = { appointments: [reply({ facts: ["obs_000000000002"] })] };
  expect(
    checkedAppointments(forgot, ctx).appointments.map((a) => a.id)
  ).toContain("apt_000000000001");
  // Its fact retired (no longer shown), or the appointment past: it goes.
  const gone = { ...ctx, shown: new Set(["obs_000000000002"]) };
  expect(
    checkedAppointments(forgot, gone).appointments.map((a) => a.id)
  ).not.toContain("apt_000000000001");
  const later = { ...ctx, today: "2026-11-12" };
  expect(
    checkedAppointments(forgot, later).appointments.map((a) => a.id)
  ).not.toContain("apt_000000000001");
});

test("a new reading that cites a held one's fact replaces it; his no holds for any reading citing all its facts", () => {
  const { appointments } = checkedAppointments(
    {
      appointments: [
        reply({ facts: ["obs_000000000001", "obs_000000000002"] }),
        reply({ facts: ["obs_000000000002", "obs_00000000000f"] }),
      ],
    },
    ctx
  );
  // One appointment, not the held one beside a copy; the one citing the refused fact stays out.
  expect(appointments).toHaveLength(1);
  expect(appointments[0]?.observations).toEqual([
    "obs_000000000001",
    "obs_000000000002",
  ]);
  expect(
    checkedAppointments(
      { appointments: [reply({ zone: "Mars/Olympus" })] },
      ctx
    ).invalid
  ).toBe(1);
});

test("the night takes over an arrival's id when its facts cite the arrival's messages, so one meeting is one event", () => {
  const facts = [
    fact("obs_000000000002", {
      source: { channel: "whatsapp", ref: "m1" },
    }),
    fact("obs_000000000001", { source: { channel: "whatsapp", ref: "m9" } }),
  ];
  const meeting = {
    allDay: false,
    end: "2026-12-01 11:00",
    start: "2026-12-01 10:00",
    zone: null,
  };
  const arrivals = arrivalsCitedBy(facts, [
    {
      id: "apt_0000000000aa",
      messages: ["whatsapp|m1", "whatsapp|m2"],
      ...meeting,
    },
    { id: "apt_0000000000bb", messages: ["whatsapp|m7"], ...meeting },
  ]);
  expect(arrivals.map((a) => [a.id, a.facts])).toEqual([
    ["apt_0000000000aa", ["obs_000000000002"]],
    ["apt_0000000000bb", []],
  ]);
  const { appointments } = checkedAppointments(
    { appointments: [reply({ ...meeting, facts: ["obs_000000000002"] })] },
    { ...ctx, arrivals, held: [] }
  );
  expect(appointments.map((a) => a.id)).toEqual(["apt_0000000000aa"]);
});

test("a held arrival can change start on its own fact while another fact cites the same message", () => {
  const held = ctx.held[0];
  if (held === undefined) {
    throw new Error("missing held appointment");
  }
  const other = "obs_000000000002";
  const { appointments } = checkedAppointments(
    {
      appointments: [
        reply({ facts: [other], start: "2026-11-11 12:00" }),
        reply({ facts: held.observations, start: "2026-11-11 15:00" }),
      ],
    },
    {
      ...ctx,
      arrivals: [
        { facts: [...held.observations, other], id: held.id, meeting: held },
      ],
      hasEvent: (id) => id === held.id,
    }
  );
  expect(appointments).toHaveLength(1);
  expect(appointments[0]).toMatchObject({
    id: held.id,
    start: "2026-11-11 15:00",
  });
});

test("when a held arrival's facts split between readings, its start distinguishes them", () => {
  const firstHeld = ctx.held[0];
  if (firstHeld === undefined) {
    throw new Error("missing held appointment");
  }
  const held: Appointment = {
    ...firstHeld,
    observations: ["obs_000000000001", "obs_000000000002"],
  };
  const { appointments } = checkedAppointments(
    {
      appointments: [
        reply({
          facts: held.observations.slice(0, 1),
          start: "2026-11-11 12:00",
        }),
        reply({ facts: held.observations.slice(1) }),
      ],
    },
    {
      ...ctx,
      arrivals: [{ facts: held.observations, id: held.id, meeting: held }],
      held: [held],
    }
  );
  expect(appointments.map((a) => [a.id, a.start])).toEqual([
    [held.id, "2026-11-11 16:00"],
  ]);
});

test("on a tie with a held appointment, the reading keeps the held id, whose event is there", () => {
  const { appointments } = checkedAppointments(
    { appointments: [reply({ facts: ["obs_000000000001"] })] },
    {
      ...ctx,
      arrivals: [
        {
          facts: ["obs_000000000001"],
          id: "apt_0000000000aa",
          meeting: {
            allDay: false,
            end: "2026-11-11 17:00",
            start: "2026-11-11 16:00",
            zone: null,
          },
        },
      ],
    }
  );
  expect(appointments.map((a) => a.id)).toEqual(["apt_000000000001"]);
});

test("a new reading of an arrival's meeting takes its id; the same hour in another zone is another meeting", () => {
  const meeting = {
    allDay: false,
    end: "2026-11-11 17:00",
    start: "2026-11-11 16:00",
    zone: null,
  };
  const arrivals = [
    {
      facts: [],
      id: "apt_0000000000aa",
      meeting: { ...meeting, zone: "Asia/Tokyo" },
    },
    { facts: [], id: "apt_0000000000bb", meeting },
  ];
  const { appointments } = checkedAppointments(
    { appointments: [reply({ facts: ["obs_000000000002"] })] },
    { ...ctx, arrivals, held: [] }
  );
  expect(appointments.map((a) => a.id)).toEqual(["apt_0000000000bb"]);
});

test("two calls at the same hour in two zones are two arrival appointments; two replies of one meeting are one", () => {
  const line = (zone: string, message: string) =>
    ({
      at: "2026-11-08T08:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: READS.arrival_appointment.prompt,
        run: "r",
      },
      messages: [message],
      promptDigest: "0123456789abcdef",
      read: "arrival_appointment",
      reply: {
        agreed: true,
        allDay: false,
        end: "2026-12-01 11:00",
        link: null,
        people: [],
        place: null,
        quote: "10:00 it is",
        start: "2026-12-01 10:00",
        title: "Call",
        zone,
      },
      schemaVersion: 1,
      starts: [0],
      unit: "unit_0000000000aa",
    }) as ModelAnalysisResult;
  const found = arrivalAppointmentsOf([
    line("Asia/Tokyo", "whatsapp|m1"),
    line("America/New_York", "whatsapp|m2"),
    line("Asia/Tokyo", "whatsapp|m3"),
  ]);
  expect(found.map((a) => a.zone)).toEqual(["Asia/Tokyo", "America/New_York"]);
  expect(new Set(found.map((a) => a.id)).size).toBe(2);
});

test("a held id with no event gives way to the arrival's of the same start, so the id holds past the window", () => {
  const { appointments } = checkedAppointments(
    { appointments: [reply({})] },
    {
      ...ctx,
      arrivals: [
        {
          facts: [],
          id: "apt_0000000000aa",
          meeting: {
            allDay: false,
            end: "2026-11-11 17:00",
            start: "2026-11-11 16:00",
            zone: null,
          },
        },
      ],
      hasEvent: () => false,
    }
  );
  expect(appointments.map((a) => a.id)).toEqual(["apt_0000000000aa"]);
});

test("two names of one zone are one meeting", () => {
  const call = {
    allDay: false,
    end: "2026-12-01 11:00",
    start: "2026-12-01 10:00",
  };
  expect(meetingKeyOf({ ...call, zone: "US/Eastern" })).toBe(
    meetingKeyOf({ ...call, zone: "America/New_York" })
  );
});

test("a whole day: two names of one zone are one meeting, the same day in two zones two; a reading with no zone joins either", () => {
  const day = { allDay: true, end: "2027-06-01", start: "2027-06-01" };
  const ny = { ...day, zone: "America/New_York" };
  expect(meetingKeyOf({ ...day, zone: "US/Eastern" })).toBe(meetingKeyOf(ny));
  expect(meetingKeyOf({ ...day, zone: "Asia/Tokyo" })).not.toBe(
    meetingKeyOf(ny)
  );
  expect(isSameMeeting({ ...day, zone: "US/Eastern" }, ny)).toBe(true);
  expect(isSameMeeting({ ...day, zone: "Asia/Tokyo" }, ny)).toBe(false);
  expect(isSameMeeting({ ...day, zone: null }, ny)).toBe(true);
  expect(isSameMeeting({ ...day, start: "2027-06-02", zone: null }, ny)).toBe(
    false
  );
});

test("a held appointment the night keeps as it was takes the arrival's id while it has no event, so the id holds past the window", () => {
  const meeting = {
    allDay: false,
    end: "2026-11-11 17:00",
    start: "2026-11-11 16:00",
    zone: null,
  };
  const arrivals = [{ facts: [], id: "apt_0000000000aa", meeting }];
  // The reply leaves the held one out: it stays, under the arrival's id when its own has no event.
  const read = (hasEvent: boolean) =>
    checkedAppointments(
      { appointments: [] },
      { ...ctx, arrivals, hasEvent: () => hasEvent }
    ).appointments.map((a) => a.id);
  expect(read(false)).toEqual(["apt_0000000000aa"]);
  expect(read(true)).toEqual(["apt_000000000001"]);
});

test("an appointment read's reply is kept only as the lines say it: quote found, link exact and https, at most 10 people", () => {
  const lines = [
    "10:02 Sam: Call on 2026-12-03 at 15:00 https://meet.example.com/abc-def",
  ];
  const said = {
    agreed: true,
    allDay: false,
    end: null,
    link: "https://meet.example.com/abc-def",
    people: Array.from({ length: 12 }, (_, i) => `P${i}`),
    place: null,
    quote: "Call on 2026-12-03 at 15:00",
    start: "2026-12-03 15:00",
    title: "Call with Sam",
    zone: null,
  };
  const read = { firstDay: "2026-12-01", lines };
  const kept = checkedAppointmentReply(said, read);
  expect(kept).toMatchObject({ end: "2026-12-03 16:00", link: said.link });
  expect(kept.agreed && kept.people).toHaveLength(10);
  expect(
    checkedAppointmentReply(
      { ...said, link: "http://meet.example.com/abc-def" },
      read
    )
  ).toMatchObject({ link: null });
  expect(
    checkedAppointmentReply(
      { ...said, link: "https://meet.example.com/other" },
      read
    )
  ).toMatchObject({ link: null });
  expect(
    checkedAppointmentReply({ ...said, quote: "Dinner on Friday" }, read)
  ).toEqual({
    agreed: false,
    refused: "its quote is not in one line",
  });
  expect(
    checkedAppointmentReply({ ...said, start: "2026-11-30 15:00" }, read)
  ).toMatchObject({ agreed: false });
  expect(
    checkedAppointmentReply({ ...said, allDay: true }, read)
  ).toMatchObject({ agreed: false });
  expect(checkedAppointmentReply({ isActionable: true }, read)).toMatchObject({
    agreed: false,
  });
  // Not real days and times, or of two precisions: refused, never thrown.
  for (const bad of [
    { end: null, start: "tomorrow" },
    { end: "2026-15-03 16:00", start: "2026-15-03 15:00" },
    { end: "2026-12-03", start: "2026-12-03 15:00" },
    { end: "2026-12-03 25:00", start: "2026-12-03 15:00" },
  ]) {
    expect(checkedAppointmentReply({ ...said, ...bad }, read)).toMatchObject({
      agreed: false,
    });
  }
  expect(
    checkedAppointmentReply({ ...said, zone: "Mars/Olympus" }, read)
  ).toMatchObject({ agreed: false });
  // A link the lines hold only longer is dropped, the appointment kept; the quote is stored as the lines say it.
  const cafe = {
    firstDay: "2026-12-01",
    lines: [
      "10:02 Sam: Café North at 15:00 https://meet.example.com/room?key=abcdef.",
    ],
  };
  expect(
    checkedAppointmentReply(
      {
        ...said,
        link: "https://meet.example.com/room?key=abc",
        quote: "CAFE NORTH",
      },
      cafe
    )
  ).toMatchObject({ agreed: true, link: null, quote: "Café North" });
  expect(
    checkedAppointmentReply(
      {
        ...said,
        link: "https://meet.example.com/room?key=abcdef",
        quote: "Café North",
      },
      cafe
    )
  ).toMatchObject({ link: "https://meet.example.com/room?key=abcdef" });
  // A quote across two messages is not one line's.
  const two = {
    firstDay: "2026-12-01",
    lines: ["10:02 Lee: see you in the room", "10:03 Lee: at three"],
  };
  expect(
    checkedAppointmentReply(
      { ...said, quote: "the room\n10:03 Lee: at three" },
      two
    )
  ).toMatchObject({ agreed: false });
  // Links as the lines hold them whole: inside brackets, with its own parentheses; a broken one dropped alone.
  const links = (line: string, link: string) =>
    checkedAppointmentReply(
      { ...said, link, quote: "Call at three" },
      { firstDay: "2026-12-01", lines: [`10:02 Sam: Call at three ${line}`] }
    );
  expect(
    links("<https://meet.example.com/a-b>", "https://meet.example.com/a-b")
  ).toMatchObject({ link: "https://meet.example.com/a-b" });
  expect(
    links(
      "(https://meet.example.com/room(foo))",
      "https://meet.example.com/room(foo)"
    )
  ).toMatchObject({ link: "https://meet.example.com/room(foo)" });
  expect(
    links(
      "https://meet.example.com/room(foo)",
      "https://meet.example.com/room(foo"
    )
  ).toMatchObject({ agreed: true, link: null });
  expect(links("https://?", "https://?")).toMatchObject({
    agreed: true,
    link: null,
  });
  expect(checkedAppointmentReply({ agreed: false }, read)).toEqual({
    agreed: false,
  });

  // Cancellation validation: requires heldIds membership and a verbatim single-line quote.
  const heldIds = new Set(["apt_000000000001"]);
  const cancelRead = {
    firstDay: "2026-12-01",
    heldIds,
    lines: [
      "10:02 Sam: Sorry, Friday dinner is off",
      "10:04 Avery: No worries, next time",
    ],
  };
  expect(
    checkedAppointmentReply(
      {
        agreed: false,
        cancelled: [
          { id: "apt_000000000001", quote: "Friday dinner is off" },
          { id: "apt_000000000001", quote: "Friday dinner is off" },
        ],
      },
      cancelRead
    )
  ).toEqual({
    agreed: false,
    cancelled: [{ id: "apt_000000000001", quote: "Friday dinner is off" }],
  });
  const unknownCancel = checkedAppointmentReply(
    {
      agreed: false,
      cancelled: [{ id: "apt_999999999999", quote: "Friday dinner is off" }],
    },
    cancelRead
  );
  expect(unknownCancel.agreed).toBe(false);
  expect(
    !unknownCancel.agreed && typeof unknownCancel.refused === "string"
  ).toBe(true);
  const badQuoteCancel = checkedAppointmentReply(
    {
      agreed: false,
      cancelled: [{ id: "apt_000000000001", quote: "invented quote" }],
    },
    cancelRead
  );
  expect(badQuoteCancel.agreed).toBe(false);
  expect(
    !badQuoteCancel.agreed && typeof badQuoteCancel.refused === "string"
  ).toBe(true);
  expect(
    checkedAppointmentReply({ agreed: false, cancelled: [] }, cancelRead)
  ).toEqual({ agreed: false });
});

test("arrivalAppointmentsOf folds cancellations order-independently and respects newer agreements and owner Undo", () => {
  const baseLine = {
    madeBy: {
      engine: "codex",
      model: "test",
      prompt: READS.arrival_appointment.prompt,
      run: "r1",
    },
    messages: ["whatsapp|m1"],
    promptDigest: "0123456789abcdef",
    read: "arrival_appointment" as const,
    schemaVersion: 1 as const,
    starts: [0],
    unit: "u1",
  };
  const reply = {
    agreed: true as const,
    allDay: false,
    end: "2027-04-23 20:00",
    link: null,
    people: ["Sam"],
    place: "Bistro Nord",
    quote: "Friday 19:00",
    start: "2027-04-23 19:00",
    title: "Dinner with Sam",
    zone: null,
  };
  const id = arrivalIdOf(reply);
  const agreedAtT1 = { ...baseLine, at: "2027-04-19T10:00:00.000Z", reply };
  const cancelledAtT2 = {
    ...baseLine,
    at: "2027-04-20T10:00:00.000Z",
    reply: {
      agreed: false as const,
      cancelled: [{ id, quote: "Friday dinner is off" }],
    },
  };
  const reAgreedAtT3 = { ...baseLine, at: "2027-04-21T10:00:00.000Z", reply };

  // Unsorted order: cancellation at T2 removes agreement at T1.
  expect(arrivalAppointmentsOf([cancelledAtT2, agreedAtT1])).toEqual([]);
  // Re-agreed at T3 brings it back.
  expect(
    arrivalAppointmentsOf([cancelledAtT2, agreedAtT1, reAgreedAtT3]).map(
      (a) => a.id
    )
  ).toEqual([id]);
  // Owner Undo (`restored`) newer than T2 overrides cancellation.
  expect(
    arrivalAppointmentsOf(
      [cancelledAtT2, agreedAtT1],
      new Map([[id, "2027-04-20T12:00:00.000Z"]])
    ).map((a) => a.id)
  ).toEqual([id]);

  // Nightly `checkedAppointments` drops cancelled IDs from both kept and stays without counting as invalid.
  const held = [
    {
      allDay: false,
      end: "2027-04-23 20:00",
      id,
      observations: ["obs_000000000001"],
      place: null,
      start: "2027-04-23 19:00",
      timeGuessed: false,
      title: "Dinner with Sam",
      zone: null,
    },
  ];
  const checked = checkedAppointments(
    {
      appointments: [
        {
          allDay: false,
          end: "2027-04-23 20:00",
          facts: ["obs_000000000001"],
          place: null,
          start: "2027-04-23 19:00",
          title: "Dinner with Sam",
          zone: null,
        },
      ],
    },
    {
      cancelled: new Set([id]),
      held,
      refused: [],
      replacedBy: () => undefined,
      shown: new Set(["obs_000000000001"]),
      today: "2027-04-20",
    }
  );
  expect(checked).toEqual({ appointments: [], invalid: 0 });
});
