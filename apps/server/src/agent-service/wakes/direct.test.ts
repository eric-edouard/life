import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY, iso, MIN } from "../../core/clock";
import type { Matchable } from "../../events/event-match";
import {
  expiredWatchesOf,
  matchesOf,
  openWatchesOf,
} from "../../host/matters/matter-waits";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import {
  effectOf,
  INSTRUCTIONS,
  instructionsOn,
  isDirectOn,
} from "../../memory/matters/instructions";
import { withOverridesOf } from "../../memory/matters/matter-delivery";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { matterSubjectOf } from "../../memory/matters/matter-subject";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterNow } from "../../records/matter-event";
import {
  assignmentWakeOf,
  DEFAULT_SETTLE_MS,
  nextWakeOf,
} from "../contracts/wake-rule";
import { queue } from "../store/agent-service-writes";
import {
  advance,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";

// His decisions of 7 Dec 2026 (refined 24 Dec 2026): the settle is 60 s by default, and "start work on this person's
// messages immediately" is one instruction (`direct`) that wakes the agent at once on each of their messages and offers
// their matters while letting Life judge when to notify (unless an explicit `interrupt` holds); "slow down" or "stop"
// replaces it. Sends stay a card's draft he answers. Made-up people only.

afterEach(() => {
  setSystemTime();
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

const at = "2026-12-07T10:00:00.000Z";
const line = (
  effect: "direct" | "interrupt" | "no-direct" | "private" | "quiet",
  scope: string,
  when = at
) => ({ at: when, effect: { about: scope, kind: effect } });

it("settle-default-60: the default settle is 60 seconds", () => {
  expect(DEFAULT_SETTLE_MS).toBe(60_000);
});

const stubMatter = (id: string, over: Partial<MatterNow> = {}): MatterNow => ({
  control: "life",
  goal: "",
  id,
  lastEventAt: at,
  lifecycle: "open",
  origin: "inferred",
  people: [],
  primary: { at, ref: `msg:whatsapp|${id}` },
  projects: [],
  revision: 1,
  splitInto: [],
  steps: [],
  ...over,
});

it("direct-matter-interrupts: direct reads as offer and high impact without implicit interrupt; explicit interrupt still overrides quiet", () => {
  const onKit = [line("direct", "person:test-kit")];
  expect(isDirectOn(onKit)).toBe(true);
  expect(effectOf(onKit, "interrupt", "quiet")).toBeUndefined();
  const m = stubMatter("matter_000000000001", {
    delivery: "private",
    impact: "low",
    people: ["person:test-kit"],
    primary: { at, channel: "gmail", ref: "msg:gmail|direct-fixture" },
    sources: [],
  });
  expect(withOverridesOf(m, onKit)).toMatchObject({
    delivery: "offer",
    impact: "high",
  });
  // "Not this matter": a later no-direct on the matter lifts it there alone.
  const notHere = [
    ...onKit,
    line("no-direct", "matter:matter_000000000001", "2026-12-07T11:00:00.000Z"),
  ];
  expect(isDirectOn(notHere)).toBe(false);
  expect(withOverridesOf(m, notHere)).toMatchObject({
    delivery: "private",
    impact: "low",
  });
  // His later "keep the visa private" still beats direct's offer; his quiet still holds.
  const kept = [
    ...onKit,
    line("private", "matter:matter_000000000001", "2026-12-07T11:00:00.000Z"),
    line("quiet", "matter:matter_000000000001", "2026-12-07T11:00:00.000Z"),
  ];
  expect(withOverridesOf(m, kept)).toMatchObject({
    delivery: "private",
    impact: "high",
  });
  expect(effectOf(kept, "interrupt", "quiet")).toBe(false);
  // A later narrower `direct` never overrides `quiet` on `all`; an explicit `interrupt` still does.
  const quietAll = line("quiet", "all", "2026-12-07T09:00:00.000Z");
  expect(effectOf([quietAll, ...onKit], "interrupt", "quiet")).toBe(false);
  expect(
    effectOf(
      [
        quietAll,
        ...onKit,
        line("interrupt", "person:test-kit", "2026-12-07T11:00:00.000Z"),
      ],
      "interrupt",
      "quiet"
    )
  ).toBe(true);
});

it("direct-skips-turn-gap-but-settles-bursts: a direct person's message skips the 10m turn gap while still settling bursts; stop puts the gap back", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  // Mark the prior turn as an event turn so turnGapOf enforces the 10-minute EVENT_GAP_MS cooldown.
  seeding(agentService.db).run(
    "update turn set cause = 'event' where agent_id = ?",
    [id]
  );
  // 2 minutes after the last turn ended: still inside the 10-minute EVENT_GAP_MS cooldown.
  advance(2 * MIN);
  const s = on(agentService, id);
  queue(agentService.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:o1",
      payload: { chat: "Test Ana", person: "person:test-ana" },
    },
  ]);
  const due = () => {
    const d = assignmentWakeOf(
      agentService.db,
      on(agentService, id),
      () => false,
      readIsDirect()
    );
    return d && { cause: d.cause, in: d.at - clock().getTime(), rank: d.rank };
  };
  // Without direct, waits for the remaining 8 minutes of EVENT_GAP_MS.
  expect(due()).toMatchObject({ cause: "event", in: 8 * MIN, rank: 2 });
  queue(agentService.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:k1",
      payload: { chat: "Test Kit", person: "person:test-kit" },
    },
  ]);
  expect(due()).toMatchObject({ cause: "event", in: 8 * MIN, rank: 2 });
  const direct = appendOwnerInstruction({
    effect: "direct",
    said: "start answering Kit's messages directly",
    scope: "person:test-kit",
    text: "Handle Kit's messages directly.",
  });
  // Direct skips the 10m turn gap, but still settles for DEFAULT_SETTLE_MS (never ranked as his answer).
  expect(due()).toMatchObject({
    cause: "event",
    in: DEFAULT_SETTLE_MS,
    rank: 2,
  });
  // A second message 30s later coalesces the burst (pushes wake to 60s after the newest message).
  advance(30_000);
  queue(agentService.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:k2",
      payload: { chat: "Test Kit", person: "person:test-kit" },
    },
  ]);
  expect(due()).toMatchObject({
    cause: "event",
    in: DEFAULT_SETTLE_MS,
    rank: 2,
  });
  // Amending keeps the control unless the amendment drops it (#3367): stopping is `effect: "none"`.
  appendOwnerInstruction({
    effect: "none",
    replaces: direct.id,
    said: "slow down on Kit",
    scope: "person:test-kit",
    text: "Kit's messages wait like anyone's again.",
  });
  expect(due()).toMatchObject({ in: 8 * MIN - 30_000 });
});

it("direct-watch: a direct matter respects its own wait filters (no blind person expansion) and never closes by code", async () => {
  const m = (id: string, over: Partial<MatterNow> = {}) =>
    stubMatter(id, { people: ["person:test-ana"], ...over });
  const ending: NonNullable<MatterNow["watch"]> = {
    ends: true,
    expects: "the key",
    since: at,
    triggers: [{ chat: "Test Ana", from_me: false, text_matches: "key" }],
  };
  const untilOnly: NonNullable<MatterNow["watch"]> = {
    ends: false,
    expects: "waiting on card answer",
    since: at,
    triggers: [],
    until: iso(Date.parse(at) + 10 * MIN),
  };
  const emptyNoUntil: NonNullable<MatterNow["watch"]> = {
    ends: false,
    expects: "no triggers or deadline",
    since: at,
    triggers: [],
  };
  const waiting = openWatchesOf(
    [
      m("matter_000000000001"),
      m("matter_000000000002", { watch: ending }),
      m("matter_000000000003"),
      m("matter_000000000007", { watch: untilOnly }),
      m("matter_000000000008", { watch: emptyNoUntil }),
    ],
    await readPeople(),
    (id) => id !== "matter_000000000003"
  );
  // Watch-less and empty-without-until direct matters synthesize no watch.
  expect(waiting.map((w) => w.id)).toEqual([
    "matter_000000000002",
    "matter_000000000007",
  ]);
  const offTopicFromAna: Matchable = {
    channel: "whatsapp",
    chat: "Family Group",
    fromMe: false,
    people: ["person:test-ana"],
    text: "ok thanks",
  };
  const onTopicFromAna: Matchable = {
    channel: "whatsapp",
    chat: "Test Ana",
    fromMe: false,
    people: ["person:test-ana"],
    text: "here is the key",
  };
  // Narrowed direct watch ignores off-topic messages from matter.people and never closes by code.
  expect(waiting[0]?.canCloseByCode).toBe(false);
  expect(waiting[0]?.triggers).toHaveLength(1);
  expect(waiting[0]?.isMatch(offTopicFromAna)).toBe(false);
  expect(waiting[0]?.isMatch(onTopicFromAna)).toBe(true);
  // `events: []` + `until` stays compiled, ignores messages from matter.people, and still expires on deadline.
  expect(waiting[1]?.triggers).toEqual([]);
  expect(waiting[1]?.isMatch(offTopicFromAna)).toBe(false);
  expect(
    expiredWatchesOf(
      waiting,
      new Set(),
      new Set(),
      new Date(Date.parse(at) + 15 * MIN)
    ).map((w) => w.matter)
  ).toEqual(["matter_000000000007"]);
  // Multi-wait direct matter keeps isDirect and canCloseByCode false on every sibling wait.
  const multi = openWatchesOf(
    [
      m("matter_000000000009", {
        waits: {
          first: ending,
          second: {
            ...ending,
            triggers: [{ person: "person:test-ana" }],
          },
        },
      }),
    ],
    await readPeople(),
    () => true
  );
  expect(multi).toHaveLength(2);
  expect(multi.every((w) => w.isDirect && !w.canCloseByCode)).toBe(true);
  const msg = (id: string, chat: string) => ({
    matchable: {
      channel: "whatsapp",
      chat,
      fromMe: false,
      people: ["person:test-ana"],
      text: "hello",
    },
    source: {
      at: iso(Date.parse(at) + MIN),
      channel: "whatsapp",
      ref: `msg:whatsapp|${id}`,
    },
  });
  expect(
    matchesOf(multi, [msg("s1", "Chat A"), msg("s2", "Chat B")])
      .get("matter_000000000009#second")
      ?.map((x) => x.ref)
  ).toEqual(["msg:whatsapp|s1", "msg:whatsapp|s2"]);
});

it("direct-watch: one without people still never closes by code; one he holds wakes nothing; one wake a look per chat, per channel", async () => {
  const people = await readPeople();
  const ending = {
    ends: true,
    expects: "the key",
    since: at,
    triggers: [{ chat: "Test Ana", from_me: false, text_matches: "key" }],
  };
  const m = (id: string, over: Partial<MatterNow>) => stubMatter(id, over);
  const [nobody] = openWatchesOf(
    [m("matter_000000000004", { watch: ending })],
    people,
    () => true
  );
  expect(nobody?.canCloseByCode).toBe(false);
  const message = (id: string, minute: number) => ({
    matchable: {
      channel: "whatsapp",
      chat: "Test Ana",
      fromMe: false,
      people: ["person:test-ana"],
      text: "ok",
    },
    source: {
      at: iso(Date.parse(at) + minute * MIN),
      channel: "whatsapp",
      ref: `msg:whatsapp|${id}`,
    },
  });
  const both = [message("a1", 1), message("a2", 2)];
  const watching = (control: MatterNow["control"]) =>
    openWatchesOf(
      [
        m("matter_000000000005", {
          control,
          people: ["person:test-ana"],
          watch: {
            ends: false,
            expects: "her reply",
            since: at,
            triggers: [{ person: "person:test-ana" }],
          },
        }),
      ],
      people,
      () => true
    );
  // One wake a look per chat, citing its first line; the worker reads the chat for the second.
  expect(
    matchesOf(watching("life"), both)
      .get("matter_000000000005")
      ?.map((x) => x.ref)
  ).toEqual(["msg:whatsapp|a1"]);
  expect(matchesOf(watching("owner"), both).size).toBe(0);
  // A line in another chat the same minute gets its own wake; a watch not handled directly still wakes once.
  const elsewhere = {
    ...message("b1", 2),
    matchable: { ...message("b1", 2).matchable, chat: "Test Group" },
  };
  expect(
    matchesOf(watching("life"), [...both, elsewhere])
      .get("matter_000000000005")
      ?.map((x) => x.ref)
  ).toEqual(["msg:whatsapp|a1", "msg:whatsapp|b1"]);
  // The same chat name on another channel is another chat: its own wake.
  const onLine = {
    matchable: { ...message("c1", 2).matchable, channel: "line" },
    source: {
      ...message("c1", 2).source,
      channel: "line",
      ref: "msg:line|c1",
    },
  };
  expect(
    matchesOf(watching("life"), [...both, onLine])
      .get("matter_000000000005")
      ?.map((x) => x.ref)
  ).toEqual(["msg:whatsapp|a1", "msg:line|c1"]);
  const notDirect = openWatchesOf(
    [
      m("matter_000000000005", {
        people: ["person:test-ana"],
        watch: {
          ends: false,
          expects: "her reply",
          since: at,
          triggers: [{ person: "person:test-ana" }],
        },
      }),
    ],
    people
  );
  expect(
    matchesOf(notDirect, [...both, elsewhere]).get("matter_000000000005")
  ).toHaveLength(1);
});

it("direct-channel: a direct chat or app holds on a matter in it, through the matter's own subject", () => {
  const m = stubMatter("matter_000000000006", {
    primary: { at, channel: "whatsapp", ref: "msg:whatsapp|p1" },
  });
  expect(
    isDirectOn(
      instructionsOn([line("direct", "channel:whatsapp")], matterSubjectOf(m))
    )
  ).toBe(true);
  expect(
    isDirectOn(
      instructionsOn([line("direct", "channel:mail")], matterSubjectOf(m))
    )
  ).toBe(false);
});

it("direct-primary-channel: readIsDirect includes the primary source's channel even when revised sources omit it", () => {
  const id = "matter_000000000007";
  appendMatterEvent({
    at,
    by: "code",
    goal: "Reply to Test Kit",
    kind: "opened",
    matterId: id,
    origin: "inferred",
    people: [],
    primary: { at, channel: "whatsapp", ref: "msg:whatsapp|p1" },
    projects: [],
  });
  appendMatterEvent({
    at: iso(Date.parse(at) + MIN),
    by: "code",
    kind: "revised",
    matterId: id,
    refs: [
      {
        at: iso(Date.parse(at) + MIN),
        channel: "mail",
        ref: "msg:mail|m2",
      },
    ],
  });
  appendOwnerInstruction({
    effect: "direct",
    said: "handle whatsapp directly",
    scope: "channel:whatsapp",
    text: "Handle WhatsApp messages directly.",
  });
  expect(readIsDirect()(id, "{}")).toBe(true);
});

it("direct-wakes-at-once: his answer still outranks an earlier direct event; an expired direct line costs no read", () => {
  const t0 = Date.parse(at);
  const s = { opened_at: iso(t0 - DAY), wait_until: iso(t0 + DAY) };
  const events = [
    {
      event_id: "d",
      name: "message.received",
      payload: "{}",
      received_at: iso(t0),
    },
    {
      event_id: "c",
      name: "draft.contested",
      payload: "{}",
      received_at: iso(t0 + MIN),
    },
  ];
  expect(
    nextWakeOf(s, [], events, DEFAULT_SETTLE_MS, (e) => e.event_id === "d")
  ).toMatchObject({
    at: t0 + MIN,
    cause: "answer",
  });
  appendOwnerInstruction({
    effect: "direct",
    said: "answer Kit directly today",
    scope: "person:test-kit",
    text: "Handle Kit directly today.",
    until: iso(clock().getTime() - MIN),
  });
  expect(
    readIsDirect()(null, JSON.stringify({ person: "person:test-kit" }))
  ).toBe(false);
});
