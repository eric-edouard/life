import type { Mock } from "bun:test";
import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  openRemindersOf,
  reminderById,
  reminderPushIdOf,
  reminderRingsByEntry,
  remindersShown,
} from "../../agent-service-reads/reminder-reads";
import {
  isPhoneRinging,
  phoneRingsOf,
  phonesHolding,
} from "../../agent-service-reads/reminder-ringing";
import { clock, HOUR, MIN, SECOND } from "../../core/clock";
import { AGENT_SERVICE_STORE, LIFE_STATE_DIR } from "../../core/paths";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { deleteFromMemoryAndTodoItems } from "../../host/acts/deletion-door";
import { recordRinging } from "../../host/connector/reminder-ringing-writes";
import {
  deletionThreadReads,
  readLifeConversation,
} from "../../host/life-thread/life-thread";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import * as zones from "../../memory/time/zone-store";
import * as push from "../../phone-push/voice-server-push";
import {
  revokedConnector,
  rpc,
  token,
} from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import phoneAsks from "../../test-data/phone-reminder-asks.json";
import { MainSessionAsk, ReminderAnswer } from "../../wire/main-session-wire";
import { tick } from "../agent-service-cycle";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { ringReminder } from "../store/reminder-writes";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import {
  readOwedRemovals,
  readUnsentThreadPushes,
} from "../store/thread-push-queue";
import {
  advance,
  callAgentToolOf,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import type { ReminderChange } from "./change-reminder";
import { changeReminder } from "./change-reminder";
import { carriedOf } from "./main-session-fresh";
import { openItemsDigestOf } from "./main-session-open-items";
import { messageOf, steeredOf } from "./main-session-prompt";
import { mainSessionFetch } from "./main-session-requests";
import { type TurnState, turnsIn } from "./main-session-turn-state";
import { reminderLineOf } from "./reminder-state";
import { answerReminder, ringDueReminders, tapReminder } from "./reminders";
import { startThreadPushRetries } from "./thread-pushes";

// His reminders from his words to his Done: set, rung by code, answered, put off, changed, stopped, late, travelled with and
// deleted. Made-up words.

let zone = "Europe/Paris";
let pushes: Mock<typeof push.notifyPhone>;
let zoned: Mock<typeof zones.zoneNow>;

beforeEach(() => {
  zone = "Europe/Paris";
  for (const file of ["reminder-phones.json", "reminder-rung.json"]) {
    rmSync(join(LIFE_STATE_DIR, file), { force: true });
  }
  pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  zoned = spyOn(zones, "zoneNow").mockImplementation(() => zone);
});
afterEach(() => {
  setSystemTime();
  pushes.mockRestore();
  zoned.mockRestore();
});

type Db = AgentService["db"];
const VITAMINS = {
  action: "set",
  said: "remind me to take my vitamins every day at 9",
  when: { at: "2026-11-18T09:00", every: { n: 1, unit: "day" } },
  title: "Take your vitamins",
} satisfies ReminderChange;

const change = (db: Db, c: ReminderChange, entry: number | null = null) =>
  changeReminder(db, c, c.said, entry).result;
const at = (iso: string) => setSystemTime(new Date(iso));
const rings = (db: Db) =>
  db
    .query<{ answer: string; id: number }, []>(
      "select id, answer from thread_entry where kind = 'reminder' and deleted_at is null order by id"
    )
    .all();
const answer = (
  db: Db,
  id: string,
  word: ReminderAnswer["answer"],
  more: Partial<ReminderAnswer> = {}
) => {
  const r = reminderById(db, id);
  return answerReminder(db, {
    answer: word,
    ...(word === "undo" ? { answeredAt: r?.answered_at ?? undefined } : {}),
    id,
    revision: r?.revision ?? 1,
    ring: r?.ring ?? 1,
    ...more,
  });
};
/** The pushes that ring him: not the silent one that has his iPhones ask again. */
const ringPushes = () =>
  pushes.mock.calls.filter(([p]) => p.kind !== "requestsForOwner.removed");
const ask = (db: Db, words: string) =>
  Number(
    seeding(db).run(
      "insert into thread_entry (asked_at, words) values (?, ?)",
      [clock().toISOString(), words]
    ).lastInsertRowid
  );

test("daily: it rings once at nine, replaces yesterday's on the thread, and pushes one id of its own", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  // 10:00 in Paris: today's nine is past.
  const set = change(db, VITAMINS);
  expect(set.nextTimes).toEqual([
    "2026-11-19T09:00+01:00[Europe/Paris]",
    "2026-11-20T09:00+01:00[Europe/Paris]",
    "2026-11-21T09:00+01:00[Europe/Paris]",
  ]);
  at("2026-11-19T07:59:58Z");
  ringDueReminders(agentService);
  expect(rings(db)).toEqual([]);

  at("2026-11-19T08:00:03Z");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  await flush();
  expect(rings(db).map((r) => r.answer)).toEqual(["Take your vitamins"]);
  expect(pushes.mock.calls).toEqual([
    [{ kind: "thread.answered", pushId: reminderPushIdOf(set.id) }],
  ]);

  at("2026-11-20T08:00:01Z");
  ringDueReminders(agentService);
  expect(rings(db)).toHaveLength(1);
  // The replaced entry's id is never given again.
  const last = rings(db)[0]?.id ?? 0;
  expect(last).toBe(2);
  expect(ask(db, "hello")).toBe(3);
});

test("every minute, as long as he asked: no cap", () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, {
    action: "set",
    said: "woof every minute",
    when: { every: { n: 1, unit: "minute" } },
    title: "Woof",
  });
  for (let i = 0; i < 90; i += 1) {
    advance(MIN);
    ringDueReminders(agentService);
  }
  expect(openRemindersOf(db)[0]?.ring).toBe(90);
  expect(rings(db)).toHaveLength(1);
});

test("Done and Later on one ring: once each, safe to repeat, never on another ring", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);

  expect(answer(db, id, "later", { minutes: 30 })).toBeUndefined();
  const putOff = reminderById(db, id);
  advance(MIN);
  // The same tap again: the first one stands, its time too.
  expect(answer(db, id, "later", { minutes: 30 })).toBeUndefined();
  expect(reminderById(db, id)).toEqual(putOff);
  advance(29 * MIN - SECOND);
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
  advance(2 * SECOND);
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ answered: null, ring: 2 });
  // His old Later, come late, puts nothing off again.
  expect(answer(db, id, "later", { ring: 1 })).toContain("rang again");
  expect(reminderById(db, id)).toMatchObject({
    again_at: null,
    answered: null,
  });

  expect(answer(db, id, "done")).toBeUndefined();
  expect(answer(db, id, "done")).toBeUndefined();
  expect(answer(db, id, "later")).toContain("changed since");
  expect(reminderById(db, id)).toMatchObject({
    answered: "done",
    state: "open",
  });

  // Tomorrow's ring is another one: today's Done, late, changes nothing.
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(answer(db, id, "done", { ring: 2 })).toBeUndefined();
  expect(reminderById(db, id)).toMatchObject({ answered: null, ring: 3 });
  expect(answer(db, id, "done", { ring: 9 })).toContain("gone");
  expect(answer(db, id, "done", { revision: 7 })).toContain("changed since");
  expect(answer(db, "rem_000000000000", "done")).toContain("gone");
});

test("once: Done ends it; put back, its ring waits again", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, {
    action: "set",
    said: "remind me to call the bakery in 20 minutes",
    when: { inMinutes: 20 },
    title: "Call the bakery",
  });
  // His phone lands in another zone meanwhile: a duration does not move.
  zone = "Asia/Bangkok";
  advance(20 * MIN);
  ringDueReminders(agentService);
  expect(rings(db)).toHaveLength(1);
  expect(answer(db, id, "done")).toBeUndefined();
  expect(reminderById(db, id)?.state).toBe("done");
  advance(HOUR);
  ringDueReminders(agentService);
  expect(rings(db)).toHaveLength(1);

  change(db, { action: "change", reminder: id, said: "put it back" });
  expect(reminderById(db, id)).toMatchObject({ answered: null, state: "open" });
  expect(answer(db, id, "done")).toBeUndefined();
});

test("nobody answers: one rings again until he does, one that stopped mattering leaves no trace", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const rent = change(db, {
    action: "set",
    ringAgainMinutes: 15,
    said: "don't let me forget the rent, in an hour",
    when: { inMinutes: 60 },
    title: "Pay the rent",
  });
  const beer = change(db, {
    action: "set",
    said: "tonight remind me not to drink beer",
    staleMinutes: 8 * 60,
    when: { at: "2026-11-18T20:00" },
    title: "No beer tonight",
  });
  advance(HOUR);
  ringDueReminders(agentService);
  advance(15 * MIN);
  ringDueReminders(agentService);
  expect(reminderById(db, rent.id)?.ring).toBe(2);
  expect(answer(db, rent.id, "done", { ring: 1 })).toBeUndefined();
  advance(HOUR);
  ringDueReminders(agentService);
  expect(reminderById(db, rent.id)?.ring).toBe(2);

  at("2026-11-18T19:00:00Z");
  ringDueReminders(agentService);
  expect(rings(db).at(-1)?.answer).toBe("No beer tonight");
  // The morning: the newest entry stays until another comes, so its id is never given twice.
  at("2026-11-19T03:00:00Z");
  ringDueReminders(agentService);
  const said = ask(db, "good morning");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(rings(db).map((r) => r.answer)).toEqual(["Pay the rent"]);
  expect(reminderById(db, beer.id)?.state).toBe("done");
  expect(ask(db, "and again")).toBe(said + 1);
});

test("asleep: one late ring that says which time it was for, none for what no longer matters, then the next future time", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const vitamins = change(db, VITAMINS);
  const beer = change(db, {
    action: "set",
    said: "tonight remind me not to drink beer",
    staleMinutes: 60,
    when: { at: "2026-11-18T20:00" },
    title: "No beer tonight",
  });
  // Off for three days, on again at 11:00.
  at("2026-11-21T10:00:00Z");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(rings(db).map((r) => r.answer)).toEqual([
    "Take your vitamins\n\nLate: this was for 09:00.",
  ]);
  expect(reminderById(db, vitamins.id)?.ring).toBe(1);
  expect(reminderById(db, beer.id)?.state).toBe("done");
  at("2026-11-23T03:00:00Z");
  ringDueReminders(agentService);
  expect(rings(db)[0]?.answer).toContain(
    "Late: this was for Sun 22 Nov, 09:00."
  );
  at("2026-11-23T08:00:00Z");
  ringDueReminders(agentService);
  expect(rings(db)[0]?.answer).toBe("Take your vitamins");
});

test("travel: nine is nine where he is, never twice the same day; a named place keeps its own time", () => {
  zone = "Asia/Bangkok";
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  const flight = change(db, {
    action: "set",
    said: "remind me when check-in opens, 10:25 Paris time tomorrow",
    when: { at: "2026-11-19T10:25" },
    title: "Check in",
    zone: "Europe/Paris",
  });
  at("2026-11-19T02:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
  // He flies west: nine comes round in Paris the same day.
  zone = "Europe/Paris";
  at("2026-11-19T08:00:05Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
  at("2026-11-19T09:25:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, flight.id)?.ring).toBe(1);
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(2);
});

test("in his words: another time, not on weekends, stop, and back", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const ten = change(db, {
    action: "change",
    reminder: id,
    said: "make it 10, not on weekends",
    when: {
      at: "2026-11-19T10:00",
      days: ["mon", "tue", "wed", "thu", "fri"],
      every: { n: 1, unit: "day" },
    },
  });
  expect(ten.nextTimes[0]).toBe("2026-11-19T10:00+01:00[Europe/Paris]");
  expect(ten.before?.schedule).toMatchObject({ at: "2026-11-18T09:00" });
  // The nine o'clock ring is left behind: its buttons on an old notification do nothing.
  expect(answer(db, id, "done", { revision: 1 })).toContain("changed since");
  change(db, { action: "stop", reminder: id, said: "stop" });
  at("2026-11-20T09:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ ring: 1, state: "stopped" });
  change(db, { action: "change", reminder: id, said: "put it back" });
  // The nine o'clock ring stays left behind. A Friday: Monday is next.
  expect(reminderById(db, id)).toMatchObject({
    answered: "moved",
    state: "open",
  });
  at("2026-11-23T09:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(2);
});

test("refused: a past time, an unknown reminder or zone, no words; asked twice in one ask, it is one", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const once =
    (when: ReminderChange["when"], more = {}) =>
    () =>
      change(db, { action: "set", said: "x", when, title: "X", ...more });
  expect(once({ at: "2026-11-18T09:00" })).toThrow("never rings");
  expect(once({ at: "2026-11-19T09:00" }, { zone: "Mars/Base" })).toThrow(
    "no time zone"
  );
  expect(once(undefined)).toThrow("needs");
  expect(once({})).toThrow("when it rings");
  expect(once({ every: { n: 1, unit: "day" } })).toThrow("time of day");
  expect(() =>
    change(db, { action: "stop", reminder: "rem_0", said: "stop" })
  ).toThrow("no reminder");
  expect(openRemindersOf(db)).toEqual([]);

  const five = {
    action: "set",
    said: "x",
    when: { inMinutes: 5 },
    title: "X",
  } as const;
  const first = change(db, five, 7).id;
  advance(2 * SECOND);
  expect(change(db, five, 7).id).toBe(first);
  expect(change(db, { ...five, when: { inMinutes: 10 } }, 7).id).not.toBe(
    first
  );
});

test("through the tool: only on his words, with a receipt; every open reminder is told apart from the ten posts", async () => {
  const t = setup();
  const { agentService } = t;
  const { db } = agentService;
  const main = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const turn = Number(
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'main_ask', ?)",
      [main, on(agentService, main).id, clock().toISOString()]
    ).lastInsertRowid
  );
  const entry = ask(db, VITAMINS.said);
  const state: TurnState = {
    acts: [],
    entry,
    followUps: new Map(),
    isTap: false,
    isStopped: false,
    say: () => undefined,
    words: [
      { ask: "test", isSpoken: false, screen: "null", text: VITAMINS.said },
    ],
  };
  turnsIn(db).set(turn, state);
  expect(
    await callAgentToolOf(t, main, "change_reminder", {
      ...VITAMINS,
      said: "words he never said",
    })
  ).toContain("Not done:");
  expect(await callAgentToolOf(t, main, "change_reminder", VITAMINS)).toContain(
    "nextTimes"
  );
  expect(state.acts).toMatchObject([
    { kind: "done", what: "Reminder set: Take your vitamins" },
  ]);
  expect(state.acts[0]).toMatchObject({
    reminder: expect.stringMatching(/^rem_/u) as unknown,
  });
  for (let i = 0; i < 15; i += 1) {
    change(db, {
      action: "set",
      said: `number ${i}`,
      when: { inMinutes: i + 1 },
      title: `Made-up thing ${i}`,
    });
  }
  advance(HOUR);
  ringDueReminders(agentService);
  const next = ask(db, "done");
  const { text } = openItemsDigestOf(db);
  // An ask leaves them to its digest; words steered into a running turn bring them whole.
  expect(messageOf(db, { words: "done" }, next).text).not.toContain(
    "Made-up thing"
  );
  expect(steeredOf(db, { words: "done" }, next).text).toContain(text);
  for (let i = 0; i < 15; i += 1) {
    expect(text).toContain(`Made-up thing ${i}"`);
  }
  expect(text).toContain("waiting for his answer");
  expect(text).not.toContain("lifeSpokeFirst");
  expect(carriedOf(db, next)).not.toContain("Made-up thing");
});

test("it rings while a phase before it fails and in a whole tick, with no turn started", async () => {
  const { agentService, fake } = setup();
  change(agentService.db, VITAMINS);
  at("2026-11-19T08:00:01Z");
  await tick(agentService, false);
  expect(rings(agentService.db)).toHaveLength(1);
  expect(fake.sessions.size).toBe(0);
});

test("on his phone: the ring with what its buttons send, opened by its push; deleted with the ask that set it, and never rung again", async () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  const db = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    at("2026-11-18T09:00:00Z");
    const asked = ask(db, VITAMINS.said);
    const kept = change(db, { ...VITAMINS, title: "Water the plants" });
    const { id } = change(db, { ...VITAMINS, staleMinutes: 600 }, asked);
    at("2026-11-19T08:00:01Z");
    ringDueReminders({ db });
    advance(SECOND);
    const ringOf = async (pushId?: string) => {
      const read = await readLifeConversation({ isHisPhone: true, pushId });
      return ("items" in read ? read.items : []).flatMap((i) =>
        "reminder" in i && i.reminder?.id === id ? [i] : []
      );
    };
    const [ring] = await ringOf();
    expect(ring).toMatchObject({
      answer: "Take your vitamins",
      refs: [],
      reminder: {
        id,
        revision: 1,
        ring: 1,
        state: "waiting",
        until: "2026-11-19T18:00:00.000Z",
      },
    });
    expect((await ringOf(reminderPushIdOf(id)))[0]?.id).toBe(ring?.id);
    // Past the time it matters it is not shown, before the tick takes it away.
    at("2026-11-19T18:00:00Z");
    expect(await ringOf()).toEqual([]);
    at("2026-11-20T08:00:01Z");
    ringDueReminders({ db });

    const request = {
      cuts: [],
      refs: [`thread:${asked}`],
      said: "forget that",
    };
    const preview = await deleteFromMemoryAndTodoItems(
      request,
      deletionThreadReads
    );
    if (!("confirm" in preview)) {
      throw new Error("expected a preview");
    }
    expect(preview.copies).toContainEqual({ id, kind: "reminder" });
    await deleteFromMemoryAndTodoItems(
      { ...request, confirm: preview.confirm },
      deletionThreadReads
    );
    // Hidden at once, before the tick.
    expect(reminderById(db, id)).toBeUndefined();
    expect(await ringOf()).toEqual([]);
    at("2026-11-22T08:00:01Z");
    ringDueReminders({ db });
    expect(
      db
        .query("select said, title, line, state from reminder where id = ?")
        .get(id)
    ).toEqual({ line: null, said: "", state: "stopped", title: "" });
    expect(rings(db).map((r) => r.answer)).toEqual(["Water the plants"]);
    expect(openRemindersOf(db).map((r) => r.id)).toEqual([kept.id]);

    // One named by its own id goes too, with its ring.
    const own = await deleteFromMemoryAndTodoItems(
      { cuts: [], refs: [kept.id], said: "that one too" },
      deletionThreadReads
    );
    expect("copies" in own && own.copies.map((c) => c.kind).sort()).toEqual([
      "reminder",
      "thread entry",
    ]);
  } finally {
    db.close();
    setSettings({ agentService: null });
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
    rmSync(CORRECTIONS, { force: true });
  }
});

test("Later rings again at the moment he picks, in an hour without one, never at one that has passed", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  expect(answer(db, id, "later")).toBeUndefined();
  expect(reminderById(db, id)?.again_at).toBe("2026-11-19T09:00:00.000Z");
  // Another moment after that moves it; sent twice, it stands.
  const evening = { at: "2026-11-19T18:30:00+01:00" };
  expect(answer(db, id, "later", evening)).toBeUndefined();
  expect(answer(db, id, "later", evening)).toBeUndefined();
  expect(reminderById(db, id)?.again_at).toBe("2026-11-19T17:30:00.000Z");
  expect(answer(db, id, "later", { at: "2026-11-19T07:00:00Z" })).toContain(
    "passed"
  );
  expect(
    ReminderAnswer.safeParse({
      answer: "done",
      id,
      minutes: 5,
      revision: 1,
      ring: 1,
    }).success
  ).toBe(false);
});

const every = (n: number, more: Partial<ReminderChange> = {}) =>
  ({
    action: "set",
    said: `stretch every ${n} minutes`,
    title: "Stretch",
    when: { every: { n, unit: "minute" } },
    ...more,
  }) satisfies ReminderChange;
/** Ticks every minute for `minutes`: how many times it rang. */
const ringsIn = (s: Pick<AgentService, "db">, id: string, minutes: number) => {
  const before = reminderById(s.db, id)?.ring ?? 0;
  for (let i = 0; i < minutes; i += 1) {
    advance(MIN);
    ringDueReminders(s);
  }
  return (reminderById(s.db, id)?.ring ?? 0) - before;
};

/** Regression case `reminder-later-outlasts-its-schedule`: a Later past the next time was dropped by it. */
test.each([1, 30])(
  "Later holds back a reminder every %i minutes until its moment, then its schedule goes on",
  (n) => {
    const { agentService } = setup();
    const { db } = agentService;
    const { id } = change(db, every(n));
    expect(ringsIn(agentService, id, n)).toBe(1);
    expect(answer(db, id, "later", { minutes: 60 })).toBeUndefined();
    const until = reminderById(db, id)?.again_at ?? "";
    const told = change(db, {
      action: "change",
      line: "Both arms",
      reminder: id,
      said: "both arms",
    });
    expect("next" in told ? told.next : undefined).toContain(
      Temporal.Instant.from(until)
        .toZonedDateTimeISO(zone)
        .toPlainTime()
        .toString({ smallestUnit: "minute" })
    );
    expect(Date.parse(told.nextTimes[0]?.split("[")[0] ?? "")).toBe(
      Date.parse(until)
    );
    expect(ringsIn(agentService, id, 59)).toBe(0);
    expect(ringsIn(agentService, id, 1)).toBe(1);
    expect(ringsIn(agentService, id, n)).toBe(1);
  }
);

test("daily at nine put off to ten tomorrow rings at ten, not at nine", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "later", { at: "2026-11-20T09:00:00Z" });
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
  at("2026-11-20T09:00:00Z");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(2);
});

test("Done while put off never rings the times his Later skipped", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, every(30));
  ringsIn(agentService, id, 30);
  answer(db, id, "later", { minutes: 60 });
  expect(ringsIn(agentService, id, 45)).toBe(0);
  expect(answer(db, id, "done")).toBeUndefined();
  expect(ringsIn(agentService, id, 14)).toBe(0);
  expect(ringsIn(agentService, id, 1)).toBe(1);
});

/** Regression case `reminder-ring-again-changed-after-its-ring`. */
test("ring again until I answer, and once is enough, both reach the ring standing now", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const again = (ringAgainMinutes: number | null) =>
    change(db, { action: "change", reminder: id, ringAgainMinutes, said: "x" });
  again(10);
  expect(ringsIn(agentService, id, 21)).toBe(2);
  again(null);
  expect(ringsIn(agentService, id, 30)).toBe(0);
  // An answered ring is not woken by it.
  answer(db, id, "done");
  again(10);
  expect(ringsIn(agentService, id, 30)).toBe(0);
});

/** Regression case `reminder-answered-push-still-buzzed`. */
test.each(["done", "later", "stop"] as const)(
  "a push that failed is not sent again after his %s",
  async (word) => {
    const { agentService } = setup();
    const { db } = agentService;
    const { id } = change(db, VITAMINS);
    pushes.mockResolvedValue(false);
    at("2026-11-19T08:00:00Z");
    ringDueReminders(agentService);
    await flush();
    expect(pushes).toHaveBeenCalledTimes(1);
    if (word === "stop") {
      change(db, { action: "stop", reminder: id, said: "stop" });
    } else {
      answer(db, id, word);
    }
    advance(30 * MIN);
    startThreadPushRetries(db);
    await flush();
    expect(ringPushes()).toHaveLength(1);
    expect(readUnsentThreadPushes(db)).toEqual([]);
  }
);

/** Regression case `reminder-put-back-undid-his-done`. */
test("stopped and put back, it is as it was: his Done stays, his Later holds, an unanswered one rings again", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const stopAndBack = (id: string) => {
    change(db, { action: "stop", reminder: id, said: "stop" });
    change(db, { action: "change", reminder: id, said: "put it back" });
    return reminderById(db, id);
  };
  const { id } = change(db, { ...VITAMINS, ringAgainMinutes: 10 });
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  expect(stopAndBack(id)).toMatchObject({ answered: null, state: "open" });
  expect(ringsIn(agentService, id, 10)).toBe(1);
  answer(db, id, "later", { minutes: 60 });
  const until = reminderById(db, id)?.again_at;
  expect(stopAndBack(id)).toMatchObject({ again_at: until, answered: "later" });
  answer(db, id, "done");
  expect(stopAndBack(id)).toMatchObject({ again_at: null, answered: "done" });
  // Its Done itself put back: it waits, and rings again.
  change(db, { action: "change", reminder: id, said: "not done after all" });
  expect(ringsIn(agentService, id, 10)).toBe(1);
});

/** Regression case `reminder-open-after-its-entry-was-deleted`. */
test("one whose ring he deleted ends once it stops mattering", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, {
    action: "set",
    said: "remind me to take the bread out in 5 minutes",
    staleMinutes: 10,
    title: "Take the bread out",
    when: { inMinutes: 5 },
  });
  expect(ringsIn(agentService, id, 5)).toBe(1);
  blankThreadEntries(db, [rings(db)[0]?.id ?? 0], [], clock().toISOString());
  // Its notification goes by the reminder's own id, the one it rang under.
  expect(readOwedRemovals(db).map((r) => r.pushId)).toContain(
    reminderPushIdOf(id)
  );
  ringsIn(agentService, id, 12);
  expect(reminderById(db, id)?.state).toBe("done");
});

/** Regression case `deleted-ring-took-the-next-one`: its rings share one push id, so a late removal took a newer ring. */
test.each(["Apple refused the removal", "it rang in the same tick"])(
  "a ring he deleted never takes the one that rang since: %s",
  async (why) => {
    const { agentService } = setup();
    const { db } = agentService;
    const { id } = change(db, {
      action: "set",
      said: "remind me to take the bread out in 5 minutes, again every 10",
      ringAgainMinutes: 10,
      title: "Take the bread out",
      when: { inMinutes: 5 },
    });
    type Push = Parameters<typeof push.notifyPhone>[0];
    const ring: Push = {
      kind: "thread.answered",
      pushId: reminderPushIdOf(id),
    };
    const removal: Push = {
      kind: "requestsForOwner.removed",
      removed: [reminderPushIdOf(id)],
    };
    const sent = async () => {
      startThreadPushRetries(db);
      await flush();
      return pushes.mock.calls.splice(0).map(([p]) => p);
    };
    const deleteRing = () =>
      blankThreadEntries(
        db,
        rings(db).map((r) => r.id),
        [],
        clock().toISOString()
      );
    advance(5 * MIN);
    ringDueReminders(agentService);
    await flush();
    expect(await sent()).toEqual([ring]);

    const isRefused = why === "Apple refused the removal";
    if (isRefused) {
      deleteRing();
      pushes.mockResolvedValue(false);
    }
    expect(await sent()).toEqual(isRefused ? [removal] : []);
    pushes.mockResolvedValue(true);
    advance(10 * MIN);
    if (!isRefused) {
      deleteRing();
    }
    ringDueReminders(agentService);
    await flush();
    expect(rings(db)).toHaveLength(1);
    expect(await sent()).toEqual([ring]);
    advance(MIN);
    expect(await sent()).toEqual([]);

    // Deleted too, the new one goes.
    deleteRing();
    expect(await sent()).toEqual([removal]);
  }
);

/** Same case: a quiet ring shows nothing, so it takes no deleted one's place. */
test("a ring he deleted is still removed after a quiet one", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  blankThreadEntries(
    db,
    rings(db).map((r) => r.id),
    [],
    clock().toISOString()
  );
  const reminder = reminderById(db, id);
  if (!reminder) {
    throw new Error("no reminder");
  }
  ringReminder(db, reminder, {
    answer: "Already taken.",
    isQuiet: true,
    next: {},
    now: clock(),
  });
  expect(readOwedRemovals(db).map((r) => r.pushId)).toContain(
    reminderPushIdOf(id)
  );
});

/** Regression case `reminder-retimed-keeps-his-done`: moving one he had done made it wait for him again. */
test("moved to another time, one he had done stays done until its next ring", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "done");
  change(db, {
    action: "change",
    reminder: id,
    said: "make it ten from tomorrow",
    when: { at: "2026-11-20T10:00", every: { n: 1, unit: "day" } },
  });
  expect(reminderById(db, id)).toMatchObject({
    again_at: null,
    answered: "done",
    state: "open",
  });
  at("2026-11-20T09:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ answered: null, ring: 2 });
});

/** Regression case `reminder-later-clock-moved-back`: a Later answered after the local clock went back rang the same time twice. */
test.each([
  { name: "after its Later rang", isRungAgain: true },
  { name: "while still put off", isRungAgain: false },
])("flown west, Done $name ends it for good", ({ isRungAgain }) => {
  zone = "Asia/Bangkok";
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  const { id } = change(db, {
    action: "set",
    said: "remind me tonight at 8 to call the bakery",
    title: "Call the bakery",
    when: { at: "2026-11-18T20:00" },
  });
  at("2026-11-18T13:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "later", { minutes: 180 });
  zone = "Europe/Paris";
  if (isRungAgain) {
    at("2026-11-18T16:00:00Z");
    ringDueReminders(agentService);
  }
  expect(reminderById(db, id)?.ring).toBe(isRungAgain ? 2 : 1);
  answer(db, id, "done");
  // Eight in the evening comes a second time, in Paris.
  at("2026-11-18T19:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({
    ring: isRungAgain ? 2 : 1,
    state: "done",
  });
});

/** Regression case `reminder-late-in-the-repeated-hour`: rung late after the clock went back, it rang again at every tick, Done or not. */
test("autumn: a ring missed asleep and rung in the repeated hour rings once", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-10-24T20:00:00Z");
  const { id } = change(db, {
    action: "set",
    said: "wake me at half past two to feed the baby",
    title: "Feed the baby",
    when: { at: "2026-10-25T02:30" },
  });
  // 02:30 came at 00:30Z, asleep; it is 02:05 again.
  at("2026-10-25T01:05:00Z");
  ringDueReminders(agentService);
  advance(MIN);
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
  answer(db, id, "done");
  at("2026-10-25T01:31:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ ring: 1, state: "done" });
});

const stands = (db: Db, id: string) => {
  const r = reminderById(db, id);
  return {
    again: r?.again_at,
    answered: r?.answered,
    at: r && "at" in r.schedule ? r.schedule.at : undefined,
    due: r?.due_at,
    state: r?.state,
    title: r?.title,
  };
};

test("Undo takes back his newest tap or change, whatever it was, once, until it rings again", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  // Nothing to take back yet.
  expect(answer(db, id, "undo", { ring: 0 })).toContain("changed since");
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const waiting = stands(db, id);
  const undoes = (act: () => unknown) => {
    expect(act()).not.toContain("changed since");
    expect(stands(db, id)).not.toEqual(waiting);
    const shown = reminderById(db, id)?.revision ?? 0;
    expect(answer(db, id, "undo", { revision: shown })).toBeUndefined();
    // Sent twice, it is taken back once.
    expect(answer(db, id, "undo", { revision: shown })).toBeUndefined();
    expect(stands(db, id)).toEqual(waiting);
  };
  undoes(() => answer(db, id, "done") ?? "");
  undoes(() => answer(db, id, "later", { minutes: 90 }) ?? "");
  undoes(() => answer(db, id, "stop") ?? "");
  undoes(() =>
    JSON.stringify(
      change(db, {
        action: "change",
        reminder: id,
        said: "make it 10",
        title: "Vitamins and iron",
        when: { at: "2026-11-19T10:00", every: { n: 1, unit: "day" } },
      })
    )
  );
  expect(answer(db, id, "done")).toBeUndefined();
  const seen = reminderById(db, id);
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(
    answer(db, id, "undo", { revision: seen?.revision, ring: seen?.ring })
  ).toContain("changed since");
  expect(stands(db, id).answered).toBeNull();
});

const ringShown = (db: Db, id: string) =>
  [...reminderRingsByEntry(db).values()].find((r) => r.id === id);
const rowsShown = (db: Db, id: string) => remindersShown(db, [id], "", clock());

/** Regression case `reminder-stopped-after-later-left-no-undo`: the ring said it was over, so its row and Undo went. */
test("Later, then Stop: its ring says stopped, with its Undo", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "later");
  answer(db, id, "stop");
  expect(ringShown(db, id)).toMatchObject({ state: "stopped", undo: true });
  expect(answer(db, id, "undo")).toBeUndefined();
  expect(ringShown(db, id)?.state).toBe("later");
});

/** Regression case `reminder-stale-undo-took-back-a-newer-answer`: the newer answer did not raise the revision, so Undo could not tell. */
test("an Undo takes back the answer it saw, never a newer one", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "later", { minutes: 30 });
  const seen = reminderById(db, id)?.answered_at ?? "";
  advance(MIN);
  // On his other phone.
  answer(db, id, "done");
  expect(answer(db, id, "undo", { answeredAt: seen })).toContain(
    "changed since"
  );
  expect(answer(db, id, "undo", { answeredAt: undefined })).toContain(
    "changed since"
  );
  expect(reminderById(db, id)?.answered).toBe("done");
  expect(answer(db, id, "undo")).toBeUndefined();
  expect(reminderById(db, id)?.answered).toBe("later");
});

/** Regression case `reminder-list-offered-to-undo-a-done-said-before-it`: Undo is for a slip, not for history. */
test("a list asked for later offers no Undo of what he did before it", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "done");
  advance(MIN);
  const asked = clock().toISOString();
  const listed = (acted: string[] = []) =>
    remindersShown(db, [id], asked, clock(), new Set(acted))[0];
  expect(listed()).toMatchObject({ state: "set" });
  expect(listed()).not.toHaveProperty("undo");
  // The entry that did it keeps it, and so does a tap on the list's own row.
  expect(listed([id])).toMatchObject({ undo: true });
  advance(MIN);
  answer(db, id, "stop", { ring: 1 });
  expect(listed()).toMatchObject({ state: "stopped", undo: true });
});

/** Regression case `reminder-never-answered-shown-done`: a green tick on what he never did. */
test("one he never answered that stopped mattering has no row, before its tick and after", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, {
    action: "set",
    said: "tonight remind me not to drink beer",
    staleMinutes: 60,
    title: "No beer tonight",
    when: { at: "2026-11-18T20:00" },
  });
  const daily = change(db, { ...VITAMINS, staleMinutes: 60 });
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  expect(rowsShown(db, daily.id)[0]?.state).toBe("waiting");
  at("2026-11-19T09:00:00Z");
  expect(rowsShown(db, daily.id)[0]?.state).toBe("set");
  ask(db, "good morning");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.state).toBe("done");
  expect(rowsShown(db, id)).toEqual([]);
  // Rung and left unanswered, it goes at its end, before the tick ends it.
  const bread = change(db, {
    action: "set",
    said: "remind me to take the bread out in 5 minutes",
    staleMinutes: 10,
    title: "Take the bread out",
    when: { inMinutes: 5 },
  });
  expect(ringsIn(agentService, bread.id, 5)).toBe(1);
  advance(10 * MIN);
  expect(rowsShown(db, bread.id)).toEqual([]);
});

/** Regression case `reminder-undone-time-change-rang-at-once`. */
test("a time change undone after its old time never rings that one; with nothing left ahead, the new time stays", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-19T07:00:00Z");
  const { id } = change(db, VITAMINS);
  const once = change(db, {
    action: "set",
    said: "call the bakery at 9",
    title: "Call the bakery",
    when: { at: "2026-11-19T09:00" },
  });
  const move = (reminder: string, when: ReminderChange["when"]) =>
    change(db, { action: "change", reminder, said: "make it 6 pm", when });
  move(id, { at: "2026-11-19T18:00", every: { n: 1, unit: "day" } });
  move(once.id, { at: "2026-11-19T18:00" });
  at("2026-11-19T10:00:00Z");
  expect(answer(db, id, "undo")).toBeUndefined();
  expect(answer(db, once.id, "undo")).toContain("passed");
  ringDueReminders(agentService);
  expect(rings(db)).toEqual([]);
  expect(reminderById(db, once.id)?.schedule).toMatchObject({
    at: "2026-11-19T18:00",
  });
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)?.ring).toBe(1);
});

/** Regression case `reminder-late-hidden-by-its-fact`: the row showed the fact alone. */
test("rung late, its row knows; on time, rung again unanswered or put off, it is not late", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, {
    ...VITAMINS,
    line: "By the coffee machine",
    ringAgainMinutes: 10,
  });
  at("2026-11-19T08:30:00Z");
  ringDueReminders(agentService);
  expect(ringShown(db, id)).toMatchObject({
    due: "2026-11-19T08:00:00Z",
    late: true,
  });
  expect(rowsShown(db, id)[0]?.late).toBe(true);
  at("2026-11-20T08:00:00Z");
  ringDueReminders(agentService);
  expect(ringShown(db, id)?.late).toBeUndefined();
  expect(ringsIn(agentService, id, 10)).toBe(1);
  expect(ringShown(db, id)?.late).toBeUndefined();
});

test("stopped by a tap before it ever rang, and put back days later, it goes on from now", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  expect(answer(db, id, "done", { ring: 0 })).toContain("changed since");
  expect(answer(db, id, "stop", { ring: 0 })).toBeUndefined();
  expect(answer(db, id, "stop", { revision: 1, ring: 0 })).toBeUndefined();
  at("2026-11-21T10:00:00Z");
  ringDueReminders(agentService);
  expect(answer(db, id, "undo", { ring: 0 })).toBeUndefined();
  ringDueReminders(agentService);
  expect(rings(db)).toEqual([]);
  at("2026-11-22T08:00:00Z");
  ringDueReminders(agentService);
  expect(rings(db)).toHaveLength(1);
});

/** Regression case `reminder-old-row-kept-its-stop`: the reply said only done, and no page reaches an old row. */
test("a tap is told how the reminder now stands, taken or refused, and that it is gone", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  const tap = (
    word: ReminderAnswer["answer"],
    revision: number,
    more: Partial<ReminderAnswer> = {}
  ) => tapReminder(db, { answer: word, id, revision, ring: 0, ...more });
  expect(tap("stop", 1)).toMatchObject({
    done: true,
    reminder: { revision: 2, state: "stopped", undo: true },
  });
  expect(tap("undo", 2)).toMatchObject({
    done: true,
    reminder: { next: "2026-11-19T08:00:00Z", revision: 3, state: "set" },
  });
  // From an old row, a page behind: refused, and it learns why.
  const old = tap("stop", 1);
  expect(old).toMatchObject({
    done: false,
    reminder: { revision: 3, state: "set" },
  });
  expect(old.why).toContain("changed since");
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const done = tap("done", 3, { ring: 1 });
  // What his phone decodes (the Kit's `ReminderRingTests`).
  expectWire("ask_life_reminder", {
    ...done,
    reminder: { ...done.reminder, id: "rem_000000000001" },
  });
  expect(done).toMatchObject({
    done: true,
    reminder: { answeredAt: "2026-11-19T08:00:00.000Z", state: "done" },
  });
  expect(
    tapReminder(db, {
      answer: "stop",
      id: "rem_000000000000",
      revision: 1,
      ring: 0,
    })
  ).toMatchObject({ done: false, reminder: null });
});

test("an answer that names reminders draws them as they stand now: one it set, those he asked for", async () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  const db = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    at("2026-11-18T09:00:00Z");
    const entry = ask(db, "what are my reminders?");
    const vitamins = change(db, VITAMINS).id;
    const bakery = change(db, {
      action: "set",
      line: "Before noon",
      said: "call the bakery tomorrow at 10",
      title: "Call the bakery",
      when: { at: "2026-11-19T10:00" },
    }).id;
    const what = "Reminder set: Call the bakery";
    seeding(db).run(
      "update thread_entry set answer = 'Two.', answered_at = ?, refs = ?, acts = ? where id = ?",
      [
        clock().toISOString(),
        JSON.stringify([vitamins, bakery]),
        JSON.stringify([{ kind: "done", reminder: bakery, what }]),
        entry,
      ]
    );
    const rows = async () => {
      const read = await readLifeConversation({ isHisPhone: true });
      return ("items" in read ? read.items : []).flatMap((i) =>
        "reminders" in i ? [i] : []
      );
    };
    advance(SECOND);
    const [first] = await rows();
    // The row says it: no receipt line beside it, and no ref left to open.
    expect(first).toMatchObject({ id: entry, refs: [] });
    expect(first?.memoryReceipt).toBeUndefined();
    expect(first?.reminders).toEqual([
      {
        id: bakery,
        line: "Before noon",
        next: "2026-11-19T09:00:00Z",
        revision: 1,
        ring: 0,
        state: "set",
        title: "Call the bakery",
      },
      {
        id: vitamins,
        next: "2026-11-19T08:00:00Z",
        revision: 1,
        ring: 0,
        state: "set",
        title: "Take your vitamins",
        when: "Every day at {09:00}",
      },
    ]);
    const states = async () =>
      (await rows())[0]?.reminders?.map((r) => r.state);
    at("2026-11-19T08:00:01Z");
    ringDueReminders({ db });
    expect(await states()).toEqual(["set", "waiting"]);
    expect(answer(db, vitamins, "done")).toBeUndefined();
    expect(answer(db, bakery, "stop", { ring: 0 })).toBeUndefined();
    expect((await rows())[0]?.reminders).toMatchObject([
      { state: "stopped", undo: true },
      { answeredAt: "2026-11-19T08:00:01.000Z", state: "done", undo: true },
    ]);
    // Asked again later, that Done is history: the row says when it rings next.
    advance(MIN);
    seeding(db).run("update thread_entry set answered_at = ? where id = ?", [
      clock().toISOString(),
      entry,
    ]);
    expect(await states()).toEqual(["stopped", "set"]);
  } finally {
    db.close();
    setSettings({ agentService: null });
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }
});

// His iPhone rings them by itself (`reminder-ringing.ts`). Made-up phones.

const PHONE = "made-up-phone";
const TABLET = "made-up-tablet";
const tokenOf = (client: string) => `token-of-${client}`;
/** The phones each push left out. */
const leftOut = () => ringPushes().map(([, except = []]) => except);
const sizes = () => leftOut().map((e) => e.length);
const planOf = (db: Db) => phoneRingsOf(db, clock());
/** The phone sets the whole plan and says so. */
const holds = (db: Db, client = PHONE) =>
  recordRinging(client, {
    held: planOf(db).map((p) => ({
      at: p.at,
      id: p.id,
      revision: p.revision,
      ...(p.repeat === undefined ? {} : { repeat: true as const }),
      ...(p.wall === undefined ? {} : { wall: p.wall }),
    })),
    isAllowed: true,
    pushToken: tokenOf(client),
  });
const ONCE = {
  action: "set",
  said: "remind me tomorrow at 9 to call the bakery",
  title: "Call the bakery",
  when: { at: "2026-11-19T09:00" },
} satisfies ReminderChange;

test("the plan: soonest first, never more than iOS keeps, a plain day as one repeat", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  change(db, { ...ONCE, when: { at: "2026-11-19T10:00" } });
  expect(planOf(db)).toMatchObject([
    { id, repeat: "day", wall: "2026-11-19T09:00" },
    { at: "2026-11-19T09:00:00Z", title: "Call the bakery" },
  ]);
  change(db, {
    action: "set",
    said: "every ten minutes, stretch",
    title: "Stretch",
    when: { every: { n: 10, unit: "minute" } },
  });
  expect(planOf(db)).toHaveLength(60);
  answer(db, id, "stop", { ring: 0 });
  expect(planOf(db).some((p) => p.id === id)).toBe(false);
});

/** Regression case `reminder-repeats-crowded-out-the-next`. */
test("one that rings again with no end leaves every other reminder its next ring", () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, { ...ONCE, ringAgainMinutes: 1 });
  change(db, { ...ONCE, title: "Far off", when: { at: "2026-12-19T09:00" } });
  const plan = planOf(db);
  expect(plan).toHaveLength(60);
  expect(plan.at(-1)).toMatchObject({ title: "Far off" });
});

test("a ring a phone holds is not pushed to it, nor called late; any other goes to all", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, ONCE);
  holds(db);
  // Set after the phone asked.
  change(db, { ...ONCE, title: "Water the plants" });
  at("2026-11-19T10:00:00Z");
  ringDueReminders(agentService);
  await flush();
  expect(sizes().toSorted((a, b) => a - b)).toEqual([0, 1]);
  expect(rings(db).map((r) => r.answer)).toContain("Call the bakery");
});

test("two phones: each is left out only of what it holds itself", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, ONCE);
  holds(db);
  recordRinging(TABLET, { isAllowed: true, pushToken: tokenOf(TABLET) });
  change(db, { ...ONCE, title: "Water the plants" });
  holds(db, TABLET);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  await flush();
  expect(sizes().toSorted((a, b) => a - b)).toEqual([1, 2]);
});

test("Life restarts between the confirmation and the ring: nothing rings twice or not at all", async () => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  let db = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    at("2026-11-18T09:00:00Z");
    change(db, ONCE);
    holds(db);
    change(db, { ...ONCE, title: "Water the plants" });
    db.close();
    db = openAgentServiceStore(AGENT_SERVICE_STORE);
    at("2026-11-19T08:00:00Z");
    // The push is refused, and Life restarts before its retry.
    pushes.mockResolvedValue(false);
    ringDueReminders({ db });
    await flush();
    db.close();
    db = openAgentServiceStore(AGENT_SERVICE_STORE);
    pushes.mockClear();
    pushes.mockResolvedValue(true);
    advance(HOUR);
    ringDueReminders({ db });
    startThreadPushRetries(db);
    await flush();
    expect(rings(db)).toHaveLength(2);
    expect(sizes().toSorted((a, b) => a - b)).toEqual([0, 1]);
  } finally {
    db.close();
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }
});

test("unanswered: the phone sets the record's own again and again, until it stops mattering", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, { ...ONCE, ringAgainMinutes: 10, staleMinutes: 45 });
  const moments = planOf(db).map((p) => p.at.slice(11, 16));
  expect(moments).toEqual(["08:00", "08:10", "08:20", "08:30", "08:40"]);
  holds(db);
  // A tick that runs a little late keeps the beat, so each one is still the ring the phone holds.
  for (const moment of moments) {
    at(`2026-11-19T${moment}:40Z`);
    ringDueReminders(agentService);
    await flush();
  }
  expect(leftOut().map((e) => e.length)).toEqual([1, 1, 1, 1, 1]);
});

test("changed since the phone set it: Life pushes it to that phone too", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, ONCE);
  holds(db);
  change(db, {
    action: "change",
    reminder: id,
    said: "make it 10",
    when: { at: "2026-11-19T10:00" },
  });
  at("2026-11-19T09:00:00Z");
  ringDueReminders(agentService);
  await flush();
  expect(leftOut()).toEqual([[]]);
});

/** Regression case `reminder-travelled-rang-twice`: the phone rings by its own wall clock, so must be matched by it. */
test("he travels: the phone rings at the new nine, and Life knows it did", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, ONCE);
  holds(db);
  zone = "Asia/Tokyo";
  at("2026-11-19T00:00:00Z");
  ringDueReminders(agentService);
  await flush();
  expect(rings(db)).toHaveLength(1);
  expect(leftOut()).toEqual([[tokenOf(PHONE)]]);
});

test("answered on the phone with the computer off: rung here then, once, never pushed", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, VITAMINS);
  holds(db);
  at("2026-11-19T12:00:00Z");
  const done = () =>
    answerReminder(db, {
      answer: "done",
      due: "2026-11-19T08:00:00Z",
      id,
      revision: 1,
      ring: 0,
    });
  expect(done()).toBeUndefined();
  expect(done()).toBeUndefined();
  ringDueReminders(agentService);
  await flush();
  expect(reminderById(db, id)).toMatchObject({ answered: "done", ring: 1 });
  expect(rings(db)).toHaveLength(1);
  // Done before any push went out: none goes.
  expect(leftOut().every((e) => e.length === 1)).toBe(true);
});

test("a Later from the phone, sent after its moment passed, still stands once", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, ONCE);
  at("2026-11-19T12:00:00Z");
  const later = () =>
    answerReminder(db, {
      answer: "later",
      at: "2026-11-19T09:00:00Z",
      due: "2026-11-19T08:00:00Z",
      id,
      revision: 1,
      ring: 0,
    });
  expect(later()).toBeUndefined();
  ringDueReminders(agentService);
  expect(later()).toBeUndefined();
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ answered: null, ring: 2 });
});

test("the clocks go back: the phone's wall nine is still the ring it holds", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2027-10-30T20:00:00Z");
  change(db, { ...ONCE, when: { at: "2027-10-31T09:00" } });
  holds(db);
  at("2027-10-31T08:00:00Z");
  ringDueReminders(agentService);
  await flush();
  expect(leftOut()).toEqual([[tokenOf(PHONE)]]);
});

/** A confirmation that comes after its ring takes nothing back: twice rather than never. */
test("the phone says it holds a ring only after Life rang it: pushed, and ringing on both", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, ONCE);
  recordRinging(PHONE, { isAllowed: true });
  const plan = planOf(db);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  recordRinging(PHONE, {
    held: plan.map((p) => ({ at: p.at, id: p.id, revision: p.revision })),
    isAllowed: true,
  });
  await flush();
  expect(leftOut()).toEqual([[]]);
});

/** Regression case `reminder-minute-repeat-rang-early`: "every minute from 15:00" rang from the moment it was set. */
test("a minute repeat starts with single rings until it is within a minute", () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, {
    action: "set",
    said: "woof every minute from 3pm",
    title: "Woof",
    when: { at: "2026-11-18T15:00", every: { n: 1, unit: "minute" } },
  });
  const early = planOf(db);
  expect(early.filter((p) => p.repeat !== undefined)).toEqual([]);
  expect(early[0]?.at).toBe("2026-11-18T14:00:00Z");
  at("2026-11-18T13:59:30Z");
  expect(planOf(db)).toMatchObject([{ repeat: "minute" }]);
});

/** Regression case `reminder-other-phone-kept-ringing`: an answer on one iPhone left the other's rings set. */
test("once an answer, a change or a deletion stands, the silent push has every iPhone ask again", async () => {
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  // The store a deletion's preview reads.
  const db = openAgentServiceStore(AGENT_SERVICE_STORE);
  at("2026-11-18T09:00:00Z");
  const asked = ask(db, "remind me");
  const { id } = change(db, VITAMINS, asked);
  const removal: Parameters<typeof push.notifyPhone> = [
    { kind: "requestsForOwner.removed", removed: [reminderPushIdOf(id)] },
  ];
  at("2026-11-19T08:00:00Z");
  ringDueReminders({ db });
  await flush();
  const toldBy = async (act: () => unknown) => {
    pushes.mockClear();
    act();
    await flush();
    return pushes.mock.calls.filter(
      ([p]) => p.kind === "requestsForOwner.removed"
    );
  };
  const tap = (answer: ReminderAnswer["answer"]) => () => {
    const r = reminderById(db, id);
    tapReminder(db, {
      answer,
      ...(answer === "undo" ? { answeredAt: r?.answered_at ?? undefined } : {}),
      id,
      revision: r?.revision ?? 1,
      ring: r?.ring ?? 1,
    });
  };
  for (const word of ["later", "undo", "done", "stop"] as const) {
    expect(await toldBy(tap(word))).toEqual([removal]);
  }
  expect(
    await toldBy(() =>
      change(db, {
        action: "change",
        reminder: id,
        said: "at ten",
        when: { at: "2026-11-20T10:00" },
      })
    )
  ).toEqual([removal]);
  const request = { cuts: [], refs: [`thread:${asked}`], said: "forget that" };
  const preview = await deleteFromMemoryAndTodoItems(
    request,
    deletionThreadReads
  );
  await deleteFromMemoryAndTodoItems(
    { ...request, confirm: "confirm" in preview ? preview.confirm : "" },
    deletionThreadReads
  );
  expect(
    await toldBy(() => {
      ringDueReminders({ db });
      startThreadPushRetries(db);
    })
  ).toEqual([removal]);
  db.close();
});

/** Regression case `reminder-put-off-done-rang-again`: Later on one notification, Done on an older one, said saved. */
test("Done on the ring he put off is Done: nothing rings after Life said it was saved", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, { ...VITAMINS, ringAgainMinutes: 10 });
  const due = "2026-11-19T08:00:00Z";
  at("2026-11-19T08:10:05Z");
  ringDueReminders(agentService);
  expect(answer(db, id, "later", { due })).toBeUndefined();
  expect(answer(db, id, "done", { due })).toBeUndefined();
  expect(reminderById(db, id)).toMatchObject({
    again_at: null,
    answered: "done",
  });
});

/** Regression case `reminder-lost-phone-kept-holding`: a phone paired again left its old pairing holding rings. */
test("the same iPhone paired again holds only as its new pairing", () => {
  const { agentService } = setup();
  const { db } = agentService;
  change(db, ONCE);
  holds(db);
  recordRinging(TABLET, { isAllowed: true, pushToken: tokenOf(PHONE) });
  const [ring] = planOf(db);
  const r = reminderById(db, ring?.id ?? "");
  expect(r && phonesHolding(r, ring?.at ?? "", true)).toEqual([]);
  expect(isPhoneRinging()).toBe(true);
});

/** Regression case `reminder-queued-later-was-refused`: kept offline past its moment, it said "That time has passed". */
test("a Later said before its moment counts however late it arrives", () => {
  const { agentService } = setup();
  const { db } = agentService;
  const { id } = change(db, ONCE);
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const later = {
    answeredAt: "2026-11-19T08:01:00Z",
    at: "2026-11-19T09:00:00Z",
  };
  at("2026-11-19T08:30:00Z");
  expect(answer(db, id, "later", later)).toBeUndefined();
  answer(db, id, "undo");
  at("2026-11-19T09:30:00Z");
  expect(answer(db, id, "later", later)).toBeUndefined();
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ ring: 2 });
});

/** Regression case `reminder-phone-later-was-invalid`: the schema refused what the phone sends, so it dropped his Later. */
test("what the phone encodes passes the door's schema and is answered", () => {
  expect(MainSessionAsk.parse(phoneAsks.reply).words).toBe("Make it 11");
  for (const word of ["done", "later", "undo"] as const) {
    const { agentService } = setup();
    const { db } = agentService;
    at("2026-11-18T10:00:00Z");
    const { id } = change(db, ONCE);
    at("2026-11-19T08:00:00Z");
    ringDueReminders(agentService);
    at("2026-11-19T08:05:00Z");
    const sent = (name: "done" | "later" | "undo") => {
      const { reminder } = MainSessionAsk.parse(phoneAsks[name]);
      if (reminder === undefined) {
        throw new Error("no reminder");
      }
      return { ...reminder, id };
    };
    // An Undo needs an answer standing.
    const stood = word === "undo" ? tapReminder(db, sent("done")).done : true;
    expect(stood).toBe(true);
    expect(tapReminder(db, sent(word))).toMatchObject({ done: true });
  }
});

/** Rings at 09:00 his time, stops mattering after half an hour, put off at 09:05 with no network. */
const offlineLater = () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  const { id } = change(db, { ...ONCE, staleMinutes: 30 });
  const later = {
    answeredAt: "2026-11-19T08:05:00Z",
    at: "2026-11-19T09:05:00Z",
    due: "2026-11-19T08:00:00Z",
    ring: 0,
  };
  return { agentService, db, id, later };
};

/** Regression case `reminder-offline-later-lost-to-the-tick`: the tick ended it, then his Later was refused. */
test("a Later said in time stands though the computer passed its ring before hearing it", () => {
  const { agentService, db, id, later } = offlineLater();
  at("2026-11-19T08:40:00Z");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ state: "done" });
  expect(answer(db, id, "later", later)).toBeUndefined();
  expect(reminderById(db, id)).toMatchObject({ state: "open" });
  at("2026-11-19T09:05:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ ring: 1, state: "open" });
});

/** Regression case `reminder-offline-later-then-done-rang-again`: the Later reopened it, and the Done after it was refused. */
test("a Later then a Done, both offline, end it whether the computer's tick came first or not", () => {
  for (const isTickFirst of [true, false]) {
    const { agentService, db, id, later } = offlineLater();
    at("2026-11-19T09:10:00Z");
    if (isTickFirst) {
      ringDueReminders(agentService);
      ringDueReminders(agentService);
    }
    expect(reminderById(db, id)?.state).toBe(isTickFirst ? "done" : "open");
    expect(answer(db, id, "later", later)).toBeUndefined();
    const done = {
      answeredAt: "2026-11-19T09:06:00Z",
      due: "2026-11-19T09:05:00Z",
      ring: 0,
    };
    expect(answer(db, id, "done", done)).toBeUndefined();
    // Its answer lost on the way, his phone sends it again.
    expect(answer(db, id, "done", done)).toBeUndefined();
    const { ring } = reminderById(db, id) ?? {};
    expect(reminderById(db, id)).toMatchObject({
      answered: "done",
      state: "done",
    });
    ringDueReminders(agentService);
    expect(reminderById(db, id)?.ring).toBe(ring ?? -1);
  }
});

/** Regression case `reminder-done-on-the-other-phone-rang-again`: Later on one iPhone, Done on the other, for one ring. */
test("a Done on the ring he put off from another phone ends it after the tick too", () => {
  const { agentService, db, id, later } = offlineLater();
  at("2026-11-19T08:40:00Z");
  ringDueReminders(agentService);
  ringDueReminders(agentService);
  expect(answer(db, id, "later", later)).toBeUndefined();
  const done = { answeredAt: "2026-11-19T08:06:00Z", due: later.due, ring: 0 };
  expect(answer(db, id, "done", done)).toBeUndefined();
  expect(reminderById(db, id)).toMatchObject({ state: "done" });
  at("2026-11-19T09:05:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ ring: 0, state: "done" });
});

test("a late Later never reopens what he finished elsewhere", () => {
  const { agentService, db, id, later } = offlineLater();
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "done");
  at("2026-11-19T08:40:00Z");
  expect(answer(db, id, "later", later)).toBeDefined();
  expect(reminderById(db, id)).toMatchObject({ state: "done" });
});

/** Regression case `reminder-done-after-a-long-later-rang-again`: `due_at` stayed ahead, so a Done on the next time read as old. */
test("Done on a put-off ring leaves the next time's Done to count", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-19T06:00:00Z");
  const { id } = change(db, {
    action: "set",
    said: "every hour from 8, stretch",
    title: "Stretch",
    when: { at: "2026-11-19T08:00", every: { n: 1, unit: "hour" } },
  });
  at("2026-11-19T07:00:00Z");
  ringDueReminders(agentService);
  answer(db, id, "later", { at: "2026-11-19T09:30:00Z" });
  answer(db, id, "done");
  // The computer is off at 09:00 his time; his iPhone rings it and he says Done.
  at("2026-11-19T08:05:00Z");
  expect(
    answer(db, id, "done", { due: "2026-11-19T08:00:00Z" })
  ).toBeUndefined();
  at("2026-11-19T08:30:00Z");
  ringDueReminders(agentService);
  expect(reminderById(db, id)).toMatchObject({ answered: "done" });
});

/** An alarm is only what he asked for, and Life never says it is set before a phone holds it. */
test("an alarm reaches the plan and reads as set only once a phone holds it", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  const made = changeReminder(
    db,
    { ...ONCE, alarm: true },
    ONCE.said,
    null
  ).result;
  expect(made.tellHim).toContain("not that it is set");
  expect(made.alarm).toBe("not yet confirmed by his iPhone");
  const [ring] = phoneRingsOf(db);
  expect(ring).toMatchObject({ alarm: true });
  recordRinging("phone", {
    held: [{ alarm: true, at: ring?.at ?? "", id: made.id, revision: 1 }],
    // Notifications off: the alarm still holds its ring.
    isAllowed: false,
    pushToken: "made-up",
  });
  const r = reminderById(db, made.id);
  expect(r && reminderLineOf(db, r)).toMatchObject({
    alarm: "set as an alarm on his iPhone",
  });
  expect(r && phonesHolding(r, ring?.at ?? "", true)).toHaveLength(1);
  // He asks for a notification again: the plan says so.
  change(db, {
    action: "change",
    alarm: false,
    reminder: made.id,
    said: "no alarm",
  });
  expect(phoneRingsOf(db)[0]).not.toHaveProperty("alarm");
});

test("a refused alarm is said to ring as a notification, and a minute one never is an alarm", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  recordRinging("phone", { isAlarmRefused: true, isAllowed: true });
  const made = changeReminder(
    db,
    { ...ONCE, alarm: true },
    ONCE.said,
    null
  ).result;
  expect(made.tellHim).toContain("doesn't allow");
  const woof = changeReminder(
    db,
    {
      action: "set",
      alarm: true,
      said: "woof every minute, as an alarm",
      title: "Woof",
      when: { every: { n: 1, unit: "minute" } },
    },
    "woof every minute, as an alarm",
    null
  ).result;
  expect(woof.tellHim).toContain("can't repeat every minute");
  const rings = phoneRingsOf(db).filter((ring) => ring.id === woof.id);
  expect(rings.some((ring) => ring.alarm)).toBe(false);
});

test("an alarm is said set only for the next ring a phone holds", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  const made = changeReminder(
    db,
    { ...ONCE, alarm: true },
    ONCE.said,
    null
  ).result;
  const [ring] = phoneRingsOf(db);
  recordRinging("phone", {
    held: [{ alarm: true, at: ring?.at ?? "", id: made.id, revision: 1 }],
    isAllowed: true,
  });
  const line = () => {
    const r = reminderById(db, made.id);
    return r && reminderLineOf(db, r);
  };
  expect(line()).toMatchObject({ alarm: "set as an alarm on his iPhone" });
  // It rang, and he puts it off: the alarm the phone held is for a moment that has passed.
  at(ring?.at ?? "");
  ringDueReminders(agentService);
  change(db, {
    action: "later",
    reminder: made.id,
    when: { inMinutes: 20 },
    said: "in 20 min",
  });
  expect(line()).toMatchObject({ alarm: "not yet confirmed by his iPhone" });
  // Held as a notification: that is what it rings as.
  recordRinging("phone", {
    held: [{ at: phoneRingsOf(db)[0]?.at ?? "", id: made.id, revision: 1 }],
    isAllowed: true,
  });
  expect(line()).toMatchObject({
    alarm: "rings as a notification: his iPhone holds it, not as an alarm",
  });
  recordRinging("phone", { isAlarmRefused: true, isAllowed: false });
  expect(line()).toMatchObject({
    alarm:
      "won't ring on his iPhone: it lets neither Life's alarms nor its notifications through",
  });
});

// What is kept from before the answer is itself ahead after a second Later, or a change made while put off.
for (const second of [
  { action: "later", at: "2026-11-19T09:45:00Z" },
  { action: "change", title: "Stretch a lot" },
] as const) {
  test(`Done after a Later then a ${second.action} leaves the next time's Done to count`, () => {
    const { agentService } = setup();
    const { db } = agentService;
    at("2026-11-19T06:00:00Z");
    const { id } = change(db, {
      action: "set",
      said: "every hour from 8, stretch",
      title: "Stretch",
      when: { at: "2026-11-19T08:00", every: { n: 1, unit: "hour" } },
    });
    at("2026-11-19T07:00:00Z");
    ringDueReminders(agentService);
    answer(db, id, "later", { at: "2026-11-19T09:30:00Z" });
    if (second.action === "later") {
      answer(db, id, "later", { at: second.at });
    } else {
      change(db, { ...second, reminder: id, said: "call it that" });
    }
    answer(db, id, "done");
    at("2026-11-19T08:05:00Z");
    expect(
      answer(db, id, "done", { due: "2026-11-19T08:00:00Z" })
    ).toBeUndefined();
    at("2026-11-19T08:30:00Z");
    ringDueReminders(agentService);
    expect(reminderById(db, id)).toMatchObject({ answered: "done" });
  });
}

// 06:30 the day before the clocks go forward, 07:00 tomorrow is 23 and a half hours ahead, yet not the next 07:00.
test("a daily reminder starting tomorrow isn't set to repeat from today when the day is 23 hours", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2027-03-27T05:30:00Z");
  const { id } = change(db, {
    action: "set",
    said: "every day at 7 from tomorrow",
    title: "Stretch",
    when: { at: "2027-03-28T07:00", every: { n: 1, unit: "day" } },
  });
  expect(phoneRingsOf(db).find((ring) => ring.id === id)).not.toHaveProperty(
    "repeat"
  );
  at("2027-03-27T06:30:00Z");
  expect(phoneRingsOf(db).find((ring) => ring.id === id)).toMatchObject({
    repeat: "day",
  });
});

test("Mac reminder taps through MCP persist Done, Later and Stop, each with its Undo, never a phone due time", async () => {
  const { agentService } = setup();
  const { db } = agentService;
  const before = readSettings();
  const taps = ["done", "later", "stop"].map((answer) => ({
    answer,
    id: change(db, { ...VITAMINS, title: answer }).id,
  }));
  at("2026-11-19T08:00:00Z");
  ringDueReminders(agentService);
  const mac = await token({ agent: undefined, macApp: true });
  // A connected assistant, one of his agents, and a Mac app he revoked.
  const refused = [
    { bearer: await token({ agent: undefined }) },
    { bearer: await token() },
    { app: revokedConnector, bearer: mac },
  ];
  // Replace only the hop to the local port. Run its admission, wire parser and SQLite transaction.
  const relay = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        mainSessionFetch(agentService, new Request(url, init)),
      { preconnect: fetch.preconnect }
    )
  );
  const Reply = z.object({
    done: z.boolean(),
    reminder: z.object({
      answeredAt: z.string().optional(),
      revision: z.number(),
      undo: z.boolean().optional(),
    }),
  });
  const replyOf = ({ json }: { json: unknown }) => {
    const { result } = z
      .object({
        result: z.object({
          content: z.tuple([z.object({ text: z.string() })]),
          isError: z.boolean(),
        }),
      })
      .parse(json);
    expect(result.isError).toBe(false);
    return Reply.parse(JSON.parse(result.content[0].text));
  };
  const stateOf = (id: string) => {
    const row = reminderById(db, id);
    return [row?.state, row?.answered, row?.again_at, row?.due_at, row?.ring];
  };
  try {
    setSettings({ agentService: {} });
    const call = async (
      reminder: object,
      bearer = mac,
      app?: typeof revokedConnector
    ) =>
      await rpc(
        bearer,
        "tools/call",
        { name: "ask_life", arguments: { reminder } },
        {},
        app
      );
    for (const { id, answer } of taps) {
      const asRung = stateOf(id);
      const tap = { answer, id, revision: 1, ring: 1 };
      const { answeredAt, revision, undo } = replyOf(await call(tap)).reminder;
      expect(undo).toBe(true);
      expect(stateOf(id)).not.toEqual(asRung);
      expect(reminderById(db, id)).toMatchObject(
        answer === "later"
          ? { answered: "later", again_at: "2026-11-19T09:00:00.000Z" }
          : answer === "done"
            ? { answered: "done" }
            : { state: "stopped" }
      );
      const takeBack = { answer: "undo", answeredAt, id, revision, ring: 1 };
      const row = reminderById(db, id);
      for (const { app, bearer } of refused) {
        const response = await call(takeBack, bearer, app);
        // The reply is JSON inside JSON, so its quotes are escaped.
        expect(JSON.stringify(response.json ?? null)).not.toContain(
          String.raw`\"done\":true`
        );
        expect(reminderById(db, id)).toEqual(row);
      }
      expect(replyOf(await call(takeBack)).done).toBe(true);
      expect(stateOf(id)).toEqual(asRung);
      expect(
        (await call({ ...tap, answer: "done", due: clock().toISOString() }))
          .json
      ).toMatchObject({ result: { isError: true } });
      expect(stateOf(id)).toEqual(asRung);
    }
    for (const args of [
      { opened: true },
      { words: "Hello", fromNotification: true },
      { words: "Hello", siri: true },
      { words: "Hello", wakeStart: clock().toISOString() },
      { ringing: { isAllowed: true } },
    ]) {
      const response = await rpc(mac, "tools/call", {
        name: "ask_life",
        arguments: args,
      });
      expect(response.json).toMatchObject({ result: { isError: true } });
    }
    // Three answers and their three Undos: nothing refused went through.
    expect(relay).toHaveBeenCalledTimes(6);
  } finally {
    relay.mockRestore();
    writeSettings(SETTINGS, before);
  }
});

test("a reminder's own sound reaches the phone that rings it, and Undo puts the old one back", () => {
  const { agentService } = setup();
  const { db } = agentService;
  at("2026-11-18T10:00:00Z");
  const said = "remind me with a knock";
  const { id } = changeReminder(
    db,
    { ...ONCE, sound: "default" },
    said,
    null
  ).result;
  expect(phoneRingsOf(db)[0]).toMatchObject({ id, sound: "default" });
  const sound = `snd_${"a".repeat(16)}`;
  change(db, { action: "change", reminder: id, said, sound });
  expect(phoneRingsOf(db)[0]).toMatchObject({ sound });
  // Another change leaves it, null clears it.
  change(db, { action: "change", reminder: id, said, title: "Call them" });
  expect(phoneRingsOf(db)[0]).toMatchObject({ sound });
  change(db, { action: "change", reminder: id, said, sound: null });
  expect(phoneRingsOf(db)[0]).not.toHaveProperty("sound");
  answer(db, id, "undo");
  expect(phoneRingsOf(db)[0]).toMatchObject({ sound });
});
