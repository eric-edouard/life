import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { openWatchesOf } from "../../host/matter-waits";
import {
  effectOf,
  INSTRUCTIONS,
  isDirectOn,
  readIsDirect,
  recordInstruction,
} from "../../memory/instructions";
import { withOverridesOf } from "../../memory/matters/matter-delivery";
import { readPeople } from "../../memory/who";
import type { MatterNow } from "../../records/matter-event";
import { DEFAULT_SETTLE_MS } from "../door/agent-wait";
import { advance, on, setup } from "../test-desk";
import { queue } from "./event-queue";
import { assignmentWakeOf } from "./steer-running-turns";

// His decisions of 7 Dec 2026: the settle is 60 s by default, and "answer this person's messages directly" is one
// instruction (`direct`) that wakes the agent at once on each of their messages, offers their matters and delivers
// their cards at once; "slow down" or "stop" replaces it. Sends stay a card's draft he answers. Made-up people only.

afterEach(() => {
  setSystemTime();
  rmSync(INSTRUCTIONS, { force: true });
});

const at = "2026-12-07T10:00:00.000Z";
const line = (
  effect: "direct" | "no-direct" | "private" | "quiet",
  scope: string,
  when = at
) => ({ at: when, effect, scope });

test("settle-default-60: his default settle is 60 seconds", () => {
  expect(PREFERENCE_DEFAULTS.wakeSettleSeconds).toBe(60);
  expect(DEFAULT_SETTLE_MS).toBe(60_000);
});

test("direct-matter-interrupts: direct reads as offer, high impact and interrupt; a later narrower no-direct or private wins", () => {
  const onKit = [line("direct", "person:test-kit")];
  expect(isDirectOn(onKit)).toBe(true);
  expect(effectOf(onKit, "interrupt", "quiet")).toBe(true);
  const m = {
    delivery: "private",
    id: "matter_000000000001",
    impact: "low",
    people: ["person:test-kit"],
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

test("direct-wakes-at-once: a direct person's message wakes its agent at once; others settle; stop puts the settle back", async () => {
  const { desk, waiting } = setup();
  const id = await waiting();
  advance(30 * 60_000);
  const s = on(desk, id);
  queue(desk.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:o1",
      payload: { chat: "Test Ana", person: "person:test-ana" },
    },
  ]);
  const due = () => {
    const d = assignmentWakeOf(
      desk.db,
      on(desk, id),
      () => false,
      readIsDirect()
    );
    return d && { cause: d.cause, in: d.at - clock().getTime(), rank: d.rank };
  };
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
  queue(desk.db, "message.received", [
    {
      assignment: s.id,
      eventId: "whatsapp:k1",
      payload: { chat: "Test Kit", person: "person:test-kit" },
    },
  ]);
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
  const direct = recordInstruction({
    effect: "direct",
    said: "start answering Kit's messages directly",
    scope: "person:test-kit",
    text: "Handle Kit's messages directly.",
  });
  // At once, as an event (never ranked as his answer).
  expect(due()).toMatchObject({ cause: "event", in: 0, rank: 2 });
  recordInstruction({
    replaces: direct.id,
    said: "slow down on Kit",
    scope: "person:test-kit",
    text: "Kit's messages wait like anyone's again.",
  });
  expect(due()).toMatchObject({ in: DEFAULT_SETTLE_MS });
});

test("direct-watch: a direct matter's watch hears each message of its people and never closes by code", async () => {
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
    triggers: [{ person: "test-ana" }],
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
