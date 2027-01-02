import {
  afterEach,
  describe,
  expect,
  test as it,
  mock,
  onTestFinished,
  setSystemTime,
  spyOn,
} from "bun:test";
import { rmSync } from "node:fs";

import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import { clock, MIN } from "../../core/clock";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_REVISION_ASKED,
} from "../../events/events";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import {
  CHAT_MARKS,
  changeLocalChatState,
} from "../../host/messaging/chat-marks";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { indexFileOf } from "../../memory/matters/matter-index";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { chatRefOf } from "../../memory/refs/refs";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { Unit } from "../../records/unit";
import { fakeMessaging } from "../../test-data/messaging-fake";
import {
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { tick } from "../agent-service-cycle";
import {
  isAskedReplyOf,
  isUnaskedReplyAssignmentOf,
} from "../assignments/reply-assignment";
import { queue } from "../store/agent-service-writes";
import {
  advance,
  ahead,
  finishAssignmentViaTool,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { readPeopleOnce } from "./agent-service-polls";
import { pollMatterWakes, routeMatterWakes } from "./arrival-route";
import { steerRunningTurns } from "./steer-running-turns";

// Draft my replies (`messaging.agentReplies`) is his standing ask for reply-owed matters (`reply:<chat>`): under
// requests-only it alone lets the observer's reply matters through, and nothing else.

// Spied on for the chat's listing (one-to-one or a group) as its source gives it.
const chatMarks = await import("../../host/messaging/chat-marks");

// Spied on for who wrote a message: no fixture message is in a store.
const messageById = await import("../../memory/units/message-by-id");

// Seeded where `requestedWakeOf` reads matters: the one log.
const REPLY_FILE = MATTER_LOG;
const ID = "matter_00000000d101";
const GOAL = "The owner has answered Ana about being back in town";

afterEach(() => {
  mock.restore();
  setSystemTime();
  for (const f of [
    REPLY_FILE,
    indexFileOf(REPLY_FILE),
    CHAT_MARKS,
    deliveriesFileOf(REPLY_FILE),
    MATTER_LOG,
    deliveriesFileOf(MATTER_LOG),
  ]) {
    rmSync(f, { force: true });
  }
});

const KNOWN = "person:test-ana";
const STRANGER = "unknown:Leo";
/** The chat's messages: the one that opened its matter, and two after it. */
const OPENING = 7;
const LATER = 8;
const LAST = 9;
const refOfMessage = (n: number): string => `msg:line|line:!chatKai/${n}`;
/** Who wrote each message of the chat, by its ref; one not here can't be opened. */
const writers = new Map<string, string>();

/** The observer's later reading of the reply matter, citing message `n`. */
const citeMessage = (n: number): void => {
  const ref = refOfMessage(n);
  advance(MIN);
  appendMatterEvent(
    {
      at: clock().toISOString(),
      by: "model",
      kind: "revised",
      matterId: ID,
      refs: [
        { at: clock().toISOString(), channel: "line", quote: "A line", ref },
      ],
    },
    { evidence: new Map([[ref, { text: "A line" }]]) }
  );
};

type Service = Awaited<ReturnType<typeof pollReplyNews>>["s"];

/** Message `n`'s wake, queued for the reply matter's worker. */
const wakeOnMessage = (
  s: Service,
  n: number
): ReturnType<typeof routeMatterWakes> => {
  const at = clock().toISOString();
  return routeMatterWakes(
    s.agentService,
    [
      {
        at,
        eventId: `${ID}:news:line:!chatKai/${n}`,
        matter: ID,
        source: { at, channel: "line", sourceRef: refOfMessage(n) },
        why: "news",
      },
    ],
    {
      isOwnerHolding: () => false,
      matterFile: MATTER_LOG,
      matterNow: (id) => id,
    }
  );
};

/** The power the worker's next turn runs at; none when no turn started. */
const nextPowerOf = async (s: Service): Promise<string | undefined> => {
  const runs = s.fake.said.length;
  advance(MIN);
  await tick(s.agentService, false);
  return s.fake.said.slice(runs).at(-1)?.power;
};

/** A reply matter the observer inferred, with fresh news, polled under the settings given. */
async function pollReplyNews(o: {
  agentReplies: boolean;
  group?: boolean;
  matterKey?: string;
  muted?: boolean;
  noChannel?: boolean;
  /** News from before he switched to requests-only. */
  oldNews?: boolean;
  /** Who the matter names (default: someone he knows). */
  people?: string[];
  requestsOnly: boolean;
  stepKind?: "to_do" | "todo_item";
  /** Who wrote its message (default: someone he knows); null when it can't be opened. */
  writer?: string | null;
}) {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  // The chat as its source lists it: one-to-one with Ana unless a group.
  const line = fakeMessaging([
    o.group === true
      ? { chat: "!chatKai", isGroup: true, members: ["ana", "stranger"] }
      : { chat: "!chatKai", members: ["ana"] },
  ]);
  line.add("!chatKai", { at: clock().toISOString(), id: "line:!chatKai/7" });
  spyOn(chatMarks, "messagingNow").mockImplementation((source) =>
    source === "line" ? line.reads : undefined
  );
  const s = setup();
  await s.waiting();
  advance(MIN);
  setSettings({
    agentService: {
      ...before.agentService,
      ...(o.requestsOnly ? { requestedWorkSince: ahead(0) } : {}),
    },
    messaging: { ...before.messaging, agentReplies: o.agentReplies },
  });
  if (o.muted === true) {
    await changeLocalChatState(
      {
        chats: [{ chat: chatRefOf("line", "!chatKai") }],
        mutedUntil: "always",
      },
      { from: "typed", said: "mute this chat" }
    );
  }
  advance(MIN);
  const id = ID;
  const at = new Date(
    clock().getTime() - (o.oldNews === true ? 3 * MIN : 0)
  ).toISOString();
  const ref = refOfMessage(OPENING);
  const writer = o.writer === undefined ? KNOWN : o.writer;
  writers.clear();
  if (writer !== null) {
    writers.set(ref, writer);
  }
  spyOn(messageById, "messageSenderOf").mockImplementation((r) =>
    writers.get(r)
  );
  const by = writer === null ? {} : { by: writer };
  const [stored] = seedMatterEvents(
    [
      {
        at,
        delivery: "private",
        evidence: "strong",
        goal: GOAL,
        id,
        impact: "low",
        matterKey: o.matterKey ?? "reply:!chatKai",
        origin: "inferred",
        people: o.people ?? ["person:test-ana"],
        primary:
          o.noChannel === true
            ? { ...by, at, quote: "A line", ref }
            : { ...by, at, channel: "line", quote: "A line", ref },
        steps: [{ kind: o.stepKind ?? "to_do", ref }],
        title: "Back in town",
      },
    ],
    REPLY_FILE
  );
  const unit = {
    date: "2026-11-18",
    end: at,
    hash: "0123456789abcdef",
    id: "unit_0000000000a1",
    key: "Test Ana",
    people: ["unknown:Ana"],
    refs: ["line:!chatKai/7"],
    schemaVersion: 1,
    source: "line",
    start: at,
    stats: { chars: 10, fromMe: 0, items: 1 },
    title: "Ana",
  } as Unit;
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    matterFile: REPLY_FILE,
    storedMatters: stored ? [{ ...stored, delivered: undefined }] : [],
    units: [unit],
    wakes: [],
  });
  const asg = activeAssignmentOfMatter(s.agentService.db, id);
  return {
    admitted: asg ? requestedWakeOf(s.agentService.db, asg).events : [],
    asg,
    s,
    woken: asg ? queuedEvents(s.agentService.db, asg.id) : [],
  };
}

it("reply-matter-asked: under requests-only, his Draft my replies gives a reply matter a worker as work he asked for", async () => {
  const { admitted, asg, woken } = await pollReplyNews({
    agentReplies: true,
    requestsOnly: true,
  });
  expect(admitted.map((e) => e.name)).toEqual([MATTER_WOKE]);
  // Still Life's inference, never his words: the dispatch's trust boundary keeps reading it.
  expect([asg?.opened_by, asg?.said]).toEqual(["agent_service", null]);
  expect(woken.map((e) => e.name)).toEqual([MATTER_WOKE]);
});

// Regression case: asked-reply-reads-every-chat. Whether one chat exists was asked beside every chat active since now: WhatsApp
// walked its whole message index for it, twice a poll, part of it from disk each time, in the step that froze up to 2.4 s.
it("asked-reply-reads-every-chat: whether a reply matter's chat exists reads that chat alone", () => {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  setSettings({ messaging: { ...before.messaging, agentReplies: true } });
  const line = fakeMessaging([{ chat: "!chatKai", members: ["ana"] }]);
  // Newer than the read's own instant, so a read of every active chat lists it each time.
  line.add("!chatKai", { at: ahead(MIN), id: "line:!chatKai/7" });
  const listed = spyOn(line.reads, "chatList");
  spyOn(chatMarks, "messagingNow").mockImplementation(() => line.reads);
  const replyIn = (chat: string) =>
    matterNowFixture({
      at: clock().toISOString(),
      goal: GOAL,
      id: ID,
      matterKey: `reply:${chat}`,
      primary: {
        at: clock().toISOString(),
        channel: "line",
        ref: refOfMessage(OPENING),
      },
    });
  expect(isAskedReplyOf(replyIn("!chatKai"))).toBe(true);
  expect(isAskedReplyOf(replyIn("!chatGone"))).toBe(false);
  expect(listed.mock.calls.map((call) => call[2])).toEqual([
    { chats: ["!chatKai"], only: true },
    { chats: ["!chatGone"], only: true },
  ]);
});

it("reply-matter-heard-wake-claims-once: a wake its matter already heard opens no fresh worker assignment once that one closed", async () => {
  const { asg, s, woken } = await pollReplyNews({
    agentReplies: true,
    requestsOnly: true,
  });
  expect(woken.map((e) => e.event_id)).toEqual([
    `${ID}:news:line:!chatKai/${OPENING}`,
  ]);
  // Its worker finished; the matter stays open and the same wake comes round each tick.
  seeding(s.agentService.db).run(
    "update assignment set closed_at = ?, outcome = 'done' where id = ?",
    [clock().toISOString(), asg?.id ?? ""]
  );
  for (let i = 0; i < 3; i++) {
    advance(MIN);
    // Heard counts as delivered, so arrival news marks its matter and stops offering it.
    expect(wakeOnMessage(s, OPENING).queued.map((w) => w.eventId)).toEqual([
      `${ID}:news:line:!chatKai/${OPENING}`,
    ]);
  }
  expect(activeAssignmentOfMatter(s.agentService.db, ID)).toBeUndefined();
});

for (const requestsOnly of [true, false]) {
  it(`reply-matter-off: with Draft my replies off, a reply matter gets no worker (requests-only ${requestsOnly})`, async () => {
    const { asg } = await pollReplyNews({ agentReplies: false, requestsOnly });
    expect(asg).toBeUndefined();
  });
}

it("reply-matter-only: Draft my replies lets no other inferred matter through requests-only", async () => {
  const { asg } = await pollReplyNews({
    agentReplies: true,
    matterKey: "confirm:ana",
    requestsOnly: true,
  });
  expect(asg).toBeUndefined();
});

it("reply-matter-muted-routes: a reply matter in a muted chat still routes because mute is observer context, not a routing gate", async () => {
  const { asg } = await pollReplyNews({
    agentReplies: true,
    muted: true,
    requestsOnly: false,
  });
  expect(asg).toBeDefined();
});

it("reply-matter-switched-off: turning Draft my replies off stops wakes to a reply matter's worker", async () => {
  const { asg, s } = await pollReplyNews({
    agentReplies: true,
    requestsOnly: false,
  });
  const at = clock().toISOString();
  const wakeOf = (n: number) => ({
    at,
    eventId: `${ID}:news:line:!chatKai/${n}`,
    matter: ID,
    source: { at, channel: "line", sourceRef: `msg:line|line:!chatKai/${n}` },
    why: "news" as const,
  });
  const route = (n: number) =>
    routeMatterWakes(s.agentService, [wakeOf(n)], {
      isOwnerHolding: () => false,
      matterFile: MATTER_LOG,
      matterNow: (id) => id,
    }).queued.length;
  expect(asg).toBeDefined();
  expect(route(8)).toBe(1);
  setSettings((now) => ({
    messaging: { ...now.messaging, agentReplies: false },
  }));
  expect(route(9)).toBe(0);
});

for (const isOn of [true, false]) {
  it(`reply-matter-dispatch-rechecks: a wake queued before Draft my replies went off is ${isOn ? "delivered while on" : "not delivered"}`, async () => {
    const { asg, s, woken } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: false,
    });
    expect([Boolean(asg), woken.length]).toEqual([true, 1]);
    if (!isOn) {
      setSettings((now) => ({
        messaging: { ...now.messaging, agentReplies: false },
      }));
    }
    const runs = s.fake.said.length;
    advance(MIN);
    await tick(s.agentService, false);
    expect(s.fake.said.length > runs).toBe(isOn);
  });
}

it("reply-matter-no-channel: a reply matter whose chat can't be checked gets no worker", async () => {
  const { asg } = await pollReplyNews({
    agentReplies: true,
    noChannel: true,
    requestsOnly: false,
  });
  expect(asg).toBeUndefined();
});

for (const isOn of [true, false]) {
  it(`reply-matter-steer-rechecks: a reply wake for a running worker ${isOn ? "steers it while on" : "never steers it once switched off"}`, async () => {
    const { s } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: false,
    });
    advance(MIN);
    await tick(s.agentService, false);
    await flush();
    writers.set(refOfMessage(LATER), KNOWN);
    wakeOnMessage(s, LATER);
    if (!isOn) {
      setSettings((now) => ({
        messaging: { ...now.messaging, agentReplies: false },
      }));
    }
    await steerRunningTurns(s.agentService);
    expect(s.fake.steered.length > 0).toBe(isOn);
  });
}

it("reply-matter-group-chat-routes: a reply matter in a group chat gets a worker when the observer opened it", async () => {
  const { asg } = await pollReplyNews({
    agentReplies: true,
    group: true,
    requestsOnly: false,
  });
  expect(asg).toBeDefined();
});

it("reply-matter-owner-opened-stays: his own assignment on a reply matter is never refused when Draft my replies is off; Life's is", async () => {
  const { asg } = await pollReplyNews({
    agentReplies: true,
    requestsOnly: false,
  });
  setSettings((now) => ({
    messaging: { ...now.messaging, agentReplies: false },
  }));
  expect(
    [
      { matter_id: asg?.matter_id ?? null, opened_by: "owner" as const },
      {
        matter_id: asg?.matter_id ?? null,
        opened_by: "agent_service" as const,
      },
    ].map(isUnaskedReplyAssignmentOf)
  ).toEqual([false, true]);
});

describe("reply matter trust", () => {
  it("reply-matter-stranger-dispatches-read-only: an unknown sender's reply matter gets a worker that runs with power reads", async () => {
    const { asg, s } = await pollReplyNews({
      agentReplies: true,
      people: [],
      requestsOnly: false,
      stepKind: "to_do",
      writer: STRANGER,
    });
    expect(asg).toBeDefined();
    const runs = s.fake.said.length;
    advance(MIN);
    await tick(s.agentService, false);
    expect(s.fake.said.length).toBeGreaterThan(runs);
    expect(s.fake.said.at(-1)?.power).toBe("reads");
  });

  it("reply-matter-known-dispatches-full: a known person's reply matter gets a worker that runs with power full", async () => {
    const { asg, s } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: false,
      stepKind: "to_do",
    });
    expect(asg).toBeDefined();
    const runs = s.fake.said.length;
    advance(MIN);
    await tick(s.agentService, false);
    expect(s.fake.said.length).toBeGreaterThan(runs);
    expect(s.fake.said.at(-1)?.power).toBe("full");
  });

  it("reply-matter-stranger-with-step: a step the model wrote, or a person it named, never gives a stranger's reply matter full power", async () => {
    const { s } = await pollReplyNews({
      agentReplies: true,
      people: [KNOWN],
      requestsOnly: false,
      stepKind: "todo_item",
      writer: STRANGER,
    });
    expect(await nextPowerOf(s)).toBe("reads");
  });

  it("reply-matter-writer-unread: a reply matter whose message can't be opened runs read-only", async () => {
    const { s } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: false,
      writer: null,
    });
    expect(await nextPowerOf(s)).toBe("reads");
  });
});

describe("reply matter trust as others write in", () => {
  for (const isGroup of [false, true]) {
    for (const [writer, power] of [
      [STRANGER, "reads"],
      [KNOWN, "full"],
    ] as const) {
      it(`reply-matter-joined: a known person's reply matter a later batch joins ${writer} to runs ${power} from then on (group ${isGroup})`, async () => {
        const { s } = await pollReplyNews({
          agentReplies: true,
          group: isGroup,
          requestsOnly: false,
        });
        writers.set(refOfMessage(LATER), writer);
        writers.set(refOfMessage(LAST), KNOWN);
        citeMessage(LATER);
        // A later reading citing the known person alone never takes the stranger's message back out.
        citeMessage(LAST);
        expect(await nextPowerOf(s)).toBe(power);
      });
    }
  }

  for (const [writer, power] of [
    [STRANGER, "reads"],
    [KNOWN, "full"],
  ] as const) {
    it(`reply-matter-woken-by: a message from ${writer} the observer hasn't read yet wakes a known person's worker at ${power}`, async () => {
      const { s } = await pollReplyNews({
        agentReplies: true,
        requestsOnly: false,
      });
      writers.set(refOfMessage(LATER), writer);
      wakeOnMessage(s, LATER);
      expect(await nextPowerOf(s)).toBe(power);
    });
  }

  it("reply-matter-no-backlog: under requests-only, a reply from before the switch gets no worker", async () => {
    const { asg } = await pollReplyNews({
      agentReplies: true,
      oldNews: true,
      requestsOnly: true,
    });
    expect(asg).toBeUndefined();
  });
});

describe("reply matter news while its worker's turn runs", () => {
  for (const isCited of [false, true]) {
    for (const [writer, isSteered] of [
      [STRANGER, false],
      [KNOWN, true],
    ] as const) {
      it(`reply-matter-steer-power: a message from ${writer} ${isSteered ? "steers" : "never steers"} the worker's running full-power turn (observer read it first: ${isCited})`, async () => {
        const { s } = await pollReplyNews({
          agentReplies: true,
          requestsOnly: false,
        });
        expect(await nextPowerOf(s)).toBe("full");
        await flush();
        writers.set(refOfMessage(LATER), writer);
        if (isCited) {
          citeMessage(LATER);
        }
        wakeOnMessage(s, LATER);
        await steerRunningTurns(s.agentService);
        expect(s.fake.steered).toHaveLength(isSteered ? 1 : 0);
        // Left out of the turn, it waits for the worker's next one, which runs read-only.
        const agent = activeAssignmentOfMatter(s.agentService.db, ID)?.agent_id;
        const row = s.eventRow(agent ?? "", `${ID}:news:line:!chatKai/8`);
        expect(row?.consumed_at).toBeNull();
        expect(row?.handed).toBe(isSteered ? 1 : 0);
      });
    }
  }
});

describe("reply matter news held back from a running turn", () => {
  for (const { before, ends, told } of [
    {
      before: async (s: Service, agent: string) =>
        await finishAssignmentViaTool(s.agentService, agent).then(
          () => "finished",
          String
        ),
      ends: "tries to finish",
      told: "more came on this matter",
    },
    {
      before: () => Promise.resolve("nothing"),
      ends: "ends without a wait",
      told: "nothing",
    },
  ]) {
    it(`reply-matter-held-news-kept: a stranger's message held back from a full-power turn gets its own read-only turn after that one ${ends}`, async () => {
      const { s } = await pollReplyNews({
        agentReplies: true,
        requestsOnly: false,
      });
      expect(await nextPowerOf(s)).toBe("full");
      await flush();
      const agent =
        activeAssignmentOfMatter(s.agentService.db, ID)?.agent_id ?? "";
      writers.set(refOfMessage(LATER), STRANGER);
      wakeOnMessage(s, LATER);
      await steerRunningTurns(s.agentService);
      expect(s.fake.steered).toHaveLength(0);
      expect(await before(s, agent)).toContain(told);
      // Its run ends, then its reminder's: released without a wait, were no news held.
      await s.end(agent);
      await flush();
      await s.end(agent);
      await flush();
      expect(await nextPowerOf(s)).toBe("reads");
      expect(s.eventRow(agent, `${ID}:news:line:!chatKai/8`)?.handed).toBe(1);
      await finishAssignmentViaTool(s.agentService, agent);
      expect(activeAssignmentOfMatter(s.agentService.db, ID)).toBeFalsy();
    });
  }

  it("reply-matter-his-answer-steers: after a stranger joins, only his answer and revision reach the running turn", async () => {
    const { asg, s } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: false,
    });
    expect(await nextPowerOf(s)).toBe("full");
    await flush();
    writers.set(refOfMessage(LATER), STRANGER);
    citeMessage(LATER);
    const at = ahead(0);
    const card = (id: string, outcome: object) => ({
      assignment: asg?.id ?? "",
      eventId:
        "revision" in outcome ? `${id}.revision@${at}` : `${id}.answered`,
      payload: { at, id, onSilence: null, ...outcome },
    });
    const seen = card("dec_000000000001", { doneSeen: { state: "seen" } });
    queue(s.agentService.db, OWNER_REQUEST_ANSWERED, [seen]);
    await steerRunningTurns(s.agentService);
    expect(s.fake.steered).toHaveLength(0);

    queue(s.agentService.db, OWNER_REQUEST_ANSWERED, [
      card("dec_000000000002", { answer: { at, options: ["proceed"] } }),
    ]);
    queue(s.agentService.db, OWNER_REQUEST_REVISION_ASKED, [
      card("dec_000000000003", { revision: { at, words: "Shorten it" } }),
    ]);
    await steerRunningTurns(s.agentService);
    expect(s.fake.steered).toHaveLength(1);
    const text = s.fake.steered[0]?.text;
    expect(text).toContain("proceed");
    expect(text).toContain("Shorten it");
    expect(text).not.toContain("doneSeen");
    expect(s.eventRow(asg?.agent_id ?? "", seen.eventId)?.handed).toBe(0);
  });

  // Regression case (#3376): in requests-only mode, a new message in a reply chat must wake its agent again even after
  // an earlier turn on that chat ended without setting an explicit wait.
  it("reply-matter-follow-up-without-wait: under requests-only, a new message wakes a reply agent that already had a turn and set no wait", async () => {
    const { asg, s } = await pollReplyNews({
      agentReplies: true,
      requestsOnly: true,
    });
    expect(asg).toBeDefined();
    expect(await nextPowerOf(s)).toBe("full");
    await flush();
    const agent = asg?.agent_id ?? "";
    // The first turn finishes without setting an explicit wait (default wait stays active).
    await s.end(agent);
    await flush();
    await s.end(agent);
    await flush();
    advance(MIN);
    writers.set(refOfMessage(LATER), KNOWN);
    const followUp = wakeOnMessage(s, LATER);
    expect(followUp.queued.map((w) => w.eventId)).toEqual([
      `${ID}:news:line:!chatKai/${LATER}`,
    ]);
    const active = activeAssignmentOfMatter(s.agentService.db, ID);
    expect(active).toBeDefined();
    const admitted = active ? requestedWakeOf(s.agentService.db, active) : null;
    expect(admitted?.events.map((e) => e.eventId)).toContain(
      `${ID}:news:line:!chatKai/${LATER}`
    );
    expect(await nextPowerOf(s)).toBe("full");
    expect(s.eventRow(agent, `${ID}:news:line:!chatKai/${LATER}`)?.handed).toBe(
      1
    );
  });
});
