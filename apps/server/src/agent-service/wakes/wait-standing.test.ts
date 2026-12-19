import { afterEach, expect, setSystemTime, test } from "bun:test";

import { filtersOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, iso, MIN, SECOND } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import { matterWatchOf } from "../../memory/matters/matter-document";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import { queue } from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  on,
  setup,
} from "../test-support/test-agent-service";
import {
  assignmentWakeOf,
  DEFAULT_SETTLE_MS,
  nextWakeOf,
  settleMsOf,
} from "./wake-rule";

// His decisions of 7 Dec 2026 on an agent's wait: the burst settle is his preference, a filter may ask longer for one
// chatty person or matter, and a filter he asked to stand stays until he lifts it. Made-up chats only.

afterEach(() => {
  setSystemTime();
});

test("burst-settle: events wake once quiet for his wakeSettleSeconds; a filter's settle_seconds asks longer", () => {
  const t0 = Date.parse("2026-11-20T10:00:00Z");
  const s = { opened_at: iso(t0 - DAY), wait_until: iso(t0 + DAY) };
  const message = (after: number) =>
    ({ name: "message.received", received_at: iso(t0 + after) }) as never;
  const dueAt = (settleMs: number, ...afters: number[]) =>
    nextWakeOf(s, [], afters.map(message), settleMs)?.at;
  // His 90 seconds: a burst wakes 90 s after its last line, never past 10 minutes after its first.
  const his = settleMsOf([ANA], 90);
  expect(his).toBe(90 * SECOND);
  expect(dueAt(his, 0, MIN)).toBe(t0 + MIN + 90 * SECOND);
  expect(dueAt(his, 0, 9 * MIN, 9.5 * MIN)).toBe(t0 + 10 * MIN);
  // One chatty person's filter asks 20 minutes: that wait settles 20 minutes, its cap moving with it.
  const chatty = settleMsOf([ANA, { ...ANA, settle_seconds: 1200 }], 90);
  expect(chatty).toBe(20 * MIN);
  expect(dueAt(chatty, 0, 5 * MIN)).toBe(t0 + 20 * MIN);
});

test("burst-settle: his wakeSettleSeconds reaches the agent service's wake rule", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  advance(30 * MIN);
  const s = on(agentService, id);
  queue(agentService.db, "message.received", [
    { assignment: s.id, eventId: "whatsapp:m1", payload: {} },
  ]);
  const dueIn = () =>
    (assignmentWakeOf(
      agentService.db,
      on(agentService, id),
      () => false,
      () => false
    )?.at ?? 0) - clock().getTime();
  expect(dueIn()).toBe(DEFAULT_SETTLE_MS);
  const before = settings();
  setSettings({ ...before, preferences: { wakeSettleSeconds: 90 } });
  try {
    expect(dueIn()).toBe(90 * SECOND);
  } finally {
    setSettings({ ...before, preferences: before.preferences ?? null });
  }
});

// The owner's decision of 19 Dec 2026: the gap after an event's turn, and a burst's longest wait, is his eventWakeGapMinutes.
test("event-gap: a burst waits at most his eventWakeGapMinutes (10 by default) after its first event", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  advance(30 * MIN);
  const first = clock().getTime();
  const message = (eventId: string) =>
    queue(agentService.db, "message.received", [
      { assignment: on(agentService, id).id, eventId, payload: {} },
    ]);
  message("whatsapp:m1");
  advance(3.5 * MIN);
  message("whatsapp:m2");
  const due = () =>
    assignmentWakeOf(
      agentService.db,
      on(agentService, id),
      () => false,
      () => false
    )?.at;
  expect(due()).toBe(first + 3.5 * MIN + DEFAULT_SETTLE_MS);
  const before = settings();
  setSettings({ ...before, preferences: { eventWakeGapMinutes: 2 } });
  try {
    expect(due()).toBe(first + 2 * MIN);
  } finally {
    setSettings({ ...before, preferences: before.preferences ?? null });
  }
});

test("standing-watch: a standing filter stays through later waits until end_standing, and a matter's watch still takes it", async () => {
  const { agentService, waiting } = setup();
  const id = await waiting();
  const whole = { chat: "Test Ana", standing: true as const };
  const keyword = { ...ANA, text_matches: "quote" };
  expect(
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [whole],
      reason: "he asked to watch this whole chat",
      until: ahead(HOUR),
    })
  ).toHaveProperty("wait");
  // A later wait that forgets it keeps it, once.
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [keyword],
    reason: "the quote",
    until: ahead(HOUR),
  });
  // Named again without the flag, it still stands.
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [keyword, { chat: "Test Ana" }],
    reason: "the quote, again",
    until: ahead(HOUR),
  });
  const filters = () => filtersOf(on(agentService, id));
  expect(filters()).toEqual([keyword, whole]);
  // He lifts it.
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    end_standing: true,
    events: [keyword],
    reason: "he said stop watching",
    until: ahead(HOUR),
  });
  expect(filters()).toEqual([keyword]);
  // Past 20 filters with its standing ones kept, the wait is refused and the old one stands.
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [whole],
    reason: "he asked again",
    until: ahead(HOUR),
  });
  const many = Array.from({ length: 20 }, (_, i) => ({
    ...ANA,
    text_matches: `word${i}`,
  }));
  expect(
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: many,
      reason: "too many",
      until: ahead(HOUR),
    })
  ).toHaveProperty("error");
  expect(filters()).toEqual([whole]);
  // A filter's settle_seconds reaches the wake rule through set_assignment_wake_conditions.
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [{ ...ANA, settle_seconds: 600 }],
    reason: "a chatty chat",
    until: ahead(DAY),
  });
  advance(30 * MIN);
  queue(agentService.db, "message.received", [
    {
      assignment: on(agentService, id).id,
      eventId: "whatsapp:m2",
      payload: {},
    },
  ]);
  expect(
    (assignmentWakeOf(
      agentService.db,
      on(agentService, id),
      () => false,
      () => false
    )?.at ?? 0) - clock().getTime()
  ).toBe(10 * MIN);
  // A matter's watch is strict: it takes the filter without the wait-only keys (`matterWatchOf`).
  expect(
    matterWatchOf({ events: [{ ...whole, settle_seconds: 600 }], reason: "r" })
      ?.triggers
  ).toEqual([{ chat: "Test Ana" }]);
});
