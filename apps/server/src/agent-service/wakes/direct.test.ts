import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY, iso, MIN } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { matchesOf, openWatchesOf } from "../../host/matters/matter-waits";
import { appendOwnerInstruction } from "../../memory/ledger/apply-instruction";
import {
  effectOf,
  INSTRUCTIONS,
  instructionsOn,
  isDirectOn,
} from "../../memory/ledger/instructions";
import { withOverridesOf } from "../../memory/matters/matter-delivery";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { matterSubjectOf } from "../../memory/matters/matter-subject";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterNow } from "../../records/matter-event";
import { queue } from "../store/agent-service-writes";
import { advance, on, setup } from "../test-support/test-agent-service";
import { assignmentWakeOf, DEFAULT_SETTLE_MS, nextWakeOf } from "./wake-rule";

// His decisions of 7 Dec 2026: the settle is 60 s by default, and "answer this person's messages directly" is one
// instruction (`direct`) that wakes the agent at once on each of their messages, offers their matters and delivers
// their cards at once; "slow down" or "stop" replaces it. Sends stay a card's draft he answers. Made-up people only.

afterEach(() => {
  setSystemTime();
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

const at = "2026-12-07T10:00:00.000Z";
const line = (
  effect: "direct" | "no-direct" | "private" | "quiet",
  scope: string,
  when = at
) => ({ at: when, effect: { about: scope, kind: effect } });

it("settle-default-60: his default settle is 60 seconds", () => {
  expect(PREFERENCE_DEFAULTS.wakeSettleSeconds).toBe(60);
  expect(DEFAULT_SETTLE_MS).toBe(60_000);
});

it("direct-matter-interrupts: direct reads as offer, high impact and interrupt; a later narrower no-direct or private wins", () => {
  const onKit = [line("direct", "person:test-kit")];
  expect(isDirectOn(onKit)).toBe(true);
  expect(effectOf(onKit, "interrupt", "quiet")).toBe(true);
  const m = {
    delivery: "private",
    id: "matter_000000000001",
    impact: "low",
    people: ["person:test-kit"],
    primary: { at, channel: "gmail", ref: "msg:gmail|direct-fixture" },
    projects: [],
    sources: [],
  } as never;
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
  // His later "keep the visa private" still beats direct's offer; his quiet beats its interrupt.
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
});

it("direct-wakes-at-once: a direct person's message wakes its agent at once; others settle; stop puts the settle back", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  advance(30 * 60_000);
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
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
  queue(agentService.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:k1",
      payload: { chat: "Test Kit", person: "person:test-kit" },
    },
  ]);
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
  const direct = appendOwnerInstruction({
    effect: "direct",
    said: "start answering Kit's messages directly",
    scope: "person:test-kit",
    text: "Handle Kit's messages directly.",
  });
  // At once, as an event (never ranked as his answer).
  expect(due()).toMatchObject({ cause: "event", in: 0, rank: 2 });
  // Amending keeps the control unless the amendment drops it (#3367): stopping is `effect: "none"`.
  appendOwnerInstruction({
    effect: "none",
    replaces: direct.id,
    said: "slow down on Kit",
    scope: "person:test-kit",
    text: "Kit's messages wait like anyone's again.",
  });
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
});

it("direct-watch: a direct matter's watch hears each message of its people and never closes by code", async () => {
  const m = (id: string, over: Partial<MatterNow> = {}) =>
    ({
      control: "life",
      id,
      lastEventAt: at,
      lifecycle: "open",
      people: ["person:test-ana"],
      ...over,
    }) as unknown as MatterNow;
  const ending = {
    ends: true,
    expects: "the key",
    since: at,
    triggers: [{ chat: "Test Ana", from_me: false, text_matches: "key" }],
  } as never;
  const waiting = openWatchesOf(
    [
      m("matter_000000000001"),
      m("matter_000000000002", { watch: ending }),
      m("matter_000000000003"),
    ],
    await readPeople(),
    (id) => id !== "matter_000000000003"
  );
  expect(waiting.map((w) => w.id)).toEqual([
    "matter_000000000001",
    "matter_000000000002",
  ]);
  expect(waiting[0]).toMatchObject({
    canCloseByCode: false,
    since: at,
    triggers: [{ person: "person:test-ana" }],
  });
  const fromAna = {
    channel: "whatsapp",
    chat: "Test Ana",
    fromMe: false,
    people: ["person:test-ana"],
    text: "ok thanks",
  };
  expect(waiting[0]?.isMatch(fromAna as never)).toBe(true);
  expect(waiting[1]?.canCloseByCode).toBe(false);
  expect(waiting[1]?.triggers).toHaveLength(2);
});

it("direct-watch: one without people still never closes by code; one he holds wakes nothing; one wake a look per chat, per channel", async () => {
  const people = await readPeople();
  const ending = {
    ends: true,
    expects: "the key",
    since: at,
    triggers: [{ chat: "Test Ana", from_me: false, text_matches: "key" }],
  };
  const m = (id: string, over: Partial<MatterNow>) =>
    ({
      control: "life",
      id,
      lastEventAt: at,
      lifecycle: "open",
      people: [],
      ...over,
    }) as unknown as MatterNow;
  const [nobody] = openWatchesOf(
    [m("matter_000000000004", { watch: ending as never })],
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
  const watching = (control: string) =>
    openWatchesOf(
      [
        m("matter_000000000005", {
          control,
          people: ["person:test-ana"],
        } as never),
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
      } as never),
    ],
    people
  );
  expect(
    matchesOf(notDirect, [...both, elsewhere]).get("matter_000000000005")
  ).toHaveLength(1);
});

it("direct-channel: a direct chat or app holds on a matter in it, through the matter's own subject", () => {
  const m = {
    id: "matter_000000000006",
    people: [],
    primary: { at, channel: "whatsapp", ref: "msg:whatsapp|p1" },
    projects: [],
  } as unknown as MatterNow;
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
