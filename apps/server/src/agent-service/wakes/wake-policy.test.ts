import { describe, expect, it, onTestFinished } from "bun:test";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { hasMovedSince } from "../../agent-service-reads/handed-work-reads";
import {
  requestedWakeOf,
  subjectBoundaryOf,
  subjectCursorOf,
  wakingEventsOf,
} from "../../agent-service-reads/requested-work";
import type { SelectedEvent } from "../../agent-service-reads/turn-event-reads";
import { WAKE_EVENT_NAMES } from "../../agent-service-reads/wake-policy";
import { DAY, HOUR, MIN } from "../../core/clock";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  assignmentWakeOf,
  isHoldingHisWords,
  nextWakeOf,
} from "../contracts/wake-rule";
import { queue } from "../store/agent-event-writes";
import { saveCursor } from "../store/agent-service-writes";
import {
  ahead,
  on,
  seeding,
  setup,
  T0,
} from "../test-support/test-agent-service";

// Every event an agent can wake on, and what the wake rules answer for it, read through the rules themselves and never
// through the table that feeds them (`agent-service-reads/wake-policy.ts`): recorded on the code before that table existed.

type Answer = [
  /** How soon: at once, or once the chat settled. */
  soon: "at once" | "settles",
  cause: string,
  /** The same on someone he said to handle directly. */
  directCause: string,
  rank: number | null,
  /** Whether it holds a close, as his unread words do. */
  words: boolean,
  /** Whether it still wakes the agent of a matter he holds. */
  own: boolean,
  /** The one instant that admits it in requests-only mode, then under fresh initiative. */
  requested: string,
  initiative: string,
];

const ANSWERS: Record<string, Answer> = {
  "message.received": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "payment.booked": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "stay.arrived": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "conversation.recorded": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "call.ended": ["settles", "event", "event", 2, false, false, "", "received"],
  "matter.woke": ["settles", "event", "event", 2, false, false, "", "received"],
  "requestForOwner.sent_back": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "requestForOwner.lapsed": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "at",
  ],
  "requestForOwner.withdrawn": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "at",
  ],
  "requestForOwner.draft_edited": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "received",
  ],
  "draft.contested": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "received",
  ],
  "draft.kept": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "received",
  ],
  "assignment.resumed": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "at",
    "at",
  ],
  "matter.handed_back": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "at",
    "at",
  ],
  "owner.day_started": [
    "at once",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
  "peer.ask": ["at once", "event", "event", 2, false, false, "", "received"],
  "peer.reply": [
    "at once",
    "event",
    "event",
    2,
    false,
    false,
    "received",
    "received",
  ],
  "runtime_approval.continued": [
    "at once",
    "answer",
    "answer",
    1,
    false,
    false,
    "",
    "received",
  ],
  "work.reported": ["at once", "event", "event", null, false, false, "", ""],
  "requestForOwner.answered": [
    "at once",
    "answer",
    "answer",
    0,
    false,
    true,
    "answer.at",
    "answer.at",
  ],
  "requestForOwner.revision_asked": [
    "at once",
    "answer",
    "answer",
    0,
    false,
    true,
    "revision.at",
    "revision.at",
  ],
  "ask.told": ["at once", "answer", "answer", 1, true, true, "at", "at"],
  main_question: [
    "at once",
    "main_question",
    "main_question",
    2,
    true,
    true,
    "received",
    "received",
  ],
  "reply.reacted": [
    "at once",
    "answer",
    "answer",
    1,
    true,
    true,
    "received",
    "received",
  ],
  // A name the store may still hold and nothing queues any more.
  "made_up.event": [
    "settles",
    "event",
    "event",
    2,
    false,
    false,
    "",
    "received",
  ],
};

// Event arguments are evaluated before queued() sets the test clock.
const eventAt = (ms: number) => new Date(T0 + ms).toISOString();
const OLD = -DAY;
/** The instants an event may carry; each case makes one of them recent and the rest old. */
const FIELDS = ["received", "at", "answer.at", "revision.at"] as const;
const withClock = (name: string, current: string) => {
  const of = (field: string) => eventAt(field === current ? HOUR : OLD);
  return {
    name,
    payload: {
      answer: { at: of("answer.at") },
      at: of("at"),
      revision: { at: of("revision.at") },
      subject: null,
    },
    received: of("received"),
  };
};

/** One waiting agent whose only queued event is `event`, read by the wake rules as they stand. */
const queued = async (event: {
  name: string;
  payload?: Record<string, unknown>;
  received?: string;
}) => {
  const t = setup();
  const agent = await t.waiting(3 * DAY);
  const { db } = t.agentService;
  const s: AssignmentRow = on(t.agentService, agent);
  seeding(db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'e1', ?, ?, ?)",
    [
      s.id,
      event.name,
      JSON.stringify({
        ...(event.name === "work.reported" ? { entry: 1, at: ahead(0) } : {}),
        from: "asg_test",
        matter: "mat_test",
        why: "watch",
        ...event.payload,
      }),
      event.received ?? ahead(0),
    ]
  );
  return { db, s };
};

const FAR = ahead(300 * DAY);
/** The next turn of an assignment whose only queued event is `name`, just in. */
const wakeOf = (name: string, isDirect: boolean) => {
  const now = ahead(0);
  const wake = nextWakeOf(
    { opened_at: now, wait_until: FAR },
    [],
    [{ event_id: "e1", name, payload: '{"why":"watch"}', received_at: now }],
    MIN,
    () => isDirect
  );
  return { cause: wake?.cause ?? "", isAtOnce: wake?.at === Date.parse(now) };
};

/** Which of the starts due at once goes first (0 his answer, 2 last), or none when nothing admits the event. */
const rankOf = async (name: string) => {
  const { db, s } = await queued(withClock(name, "answer.at"));
  const wake = assignmentWakeOf(
    db,
    s,
    () => false,
    () => false
  );
  return wake && wake.events.length > 0 ? wake.rank : null;
};

type Mode = "initiative" | "requested";
const admittedBy = async (name: string, mode: Mode): Promise<string> => {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  const admitted: string[] = [];
  for (const field of FIELDS) {
    // oxlint-disable-next-line no-await-in-loop -- each reads the settings the one before it wrote.
    const { db, s } = await queued(withClock(name, field));
    // After its wait began, so only an act of his since then admits it.
    const since = ahead(MIN);
    setSettings({
      agentService: {
        ...before.agentService,
        ...(mode === "requested"
          ? { requestedWorkSince: since }
          : { initiative: { requestedSince: since, since } }),
      },
    });
    if (requestedWakeOf(db, s).events.length > 0) {
      admitted.push(field);
    }
    writeSettings(SETTINGS, before);
  }
  return admitted.join(", ");
};

const answerOf = async (name: string): Promise<Answer> => {
  const plain = wakeOf(name, false);
  const { db, s } = await queued({ name });
  const event: Pick<SelectedEvent, "name" | "payload"> = {
    name,
    payload: JSON.stringify(withClock(name, "answer.at").payload),
  };
  return [
    plain.isAtOnce ? "at once" : "settles",
    plain.cause,
    wakeOf(name, true).cause,
    await rankOf(name),
    isHoldingHisWords(db, s),
    wakingEventsOf([event], true).length > 0,
    await admittedBy(name, "requested"),
    await admittedBy(name, "initiative"),
  ];
};

describe("wake policy", () => {
  it("answers for every event of the table, and one outside it", () => {
    expect(Object.keys(ANSWERS).toSorted()).toEqual(
      [...WAKE_EVENT_NAMES, "made_up.event"].toSorted()
    );
  });

  for (const [name, answer] of Object.entries(ANSWERS)) {
    it(`${name} wakes as it did before the table`, async () => {
      expect(await answerOf(name)).toEqual(answer);
    });
  }

  it("observing a completed setup cannot release held work or count as the owner's answer", async () => {
    const name = "requestForOwner.answered";
    const { db, s } = await queued({
      name,
      payload: { at: eventAt(HOUR), doneSeen: { state: "seen" } },
      received: eventAt(2 * HOUR),
    });
    const wake = (held: boolean) =>
      assignmentWakeOf(
        db,
        s,
        () => held,
        () => false
      );
    expect(wake(false)?.rank).toBe(1);
    expect(wake(true)).toBeNull();
    expect(hasMovedSince(db, s.id, ahead(MIN))).toBe(false);
    const before = readSettings();
    onTestFinished(() => writeSettings(SETTINGS, before));
    const since = ahead(MIN);
    setSettings({
      agentService: {
        ...before.agentService,
        initiative: { since, requestedSince: since },
      },
    });
    expect(requestedWakeOf(db, s).events).toHaveLength(1);
    setSettings({
      agentService: {
        ...before.agentService,
        initiative: { since: ahead(HOUR + MIN), requestedSince: since },
      },
    });
    expect(requestedWakeOf(db, s).events).toHaveLength(0);
  });

  it("a late poll cannot bring an old observation into the current explicit wait", async () => {
    const name = "requestForOwner.answered";
    const before = readSettings();
    onTestFinished(() => writeSettings(SETTINGS, before));
    const { db, s } = await queued({
      name,
      payload: { at: eventAt(-DAY), doneSeen: { state: "seen" } },
      received: eventAt(HOUR),
    });
    setSettings({
      agentService: {
        ...before.agentService,
        requestedWorkSince: ahead(-HOUR),
      },
    });
    expect(requestedWakeOf(db, s).events).toHaveLength(0);
    seeding(db).run("update event set payload = ? where assignment_id = ?", [
      JSON.stringify({ at: ahead(MIN), doneSeen: { state: "seen" } }),
      s.id,
    ]);
    expect(requestedWakeOf(db, s).events).toHaveLength(1);
    saveCursor(
      db,
      subjectCursorOf(s.id),
      JSON.stringify(subjectBoundaryOf(db, "subject_new"))
    );
    expect(requestedWakeOf(db, s).events).toHaveLength(0);
    seeding(db).run("update event set payload = ? where assignment_id = ?", [
      JSON.stringify({
        answer: { at: ahead(MIN), options: ["continue"] },
        at: ahead(HOUR),
        doneSeen: { state: "seen" },
      }),
      s.id,
    ]);
    expect(requestedWakeOf(db, s).events).toHaveLength(1);
    setSettings({
      agentService: {
        ...before.agentService,
        requestedWorkSince: ahead(2 * MIN),
      },
    });
    expect(requestedWakeOf(db, s).events).toHaveLength(0);
  });

  it("an explicit answer still counts even with a later observation, missing evidence never does", () => {
    const held = (data: unknown) =>
      wakingEventsOf(
        [{ name: "requestForOwner.answered", payload: JSON.stringify(data) }],
        true
      );
    const seen = { at: ahead(HOUR), doneSeen: { state: "seen" } };
    expect(held({ ...seen, answer: { at: ahead(MIN) } })).toHaveLength(1);
    expect(held(seen)).toHaveLength(0);
    expect(held({})).toHaveLength(0);
    expect(held({ answer: { at: "invalid" } })).toHaveLength(0);
    expect(
      wakingEventsOf([{ name: "requestForOwner.answered", payload: "{" }], true)
    ).toHaveLength(0);
  });

  it("queues no event without a row: it does not compile", () => {
    const { agentService } = setup();
    // @ts-expect-error -- a made-up event with no row in the wake policy.
    const queueIt = () => queue(agentService.db, "made_up.event", []);
    expect(queueIt).not.toThrow();
  });
});
