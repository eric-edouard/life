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
import { dirname } from "node:path";

import {
  openRemindersOf,
  reminderById,
  reminderPushIdOf,
} from "../../agent-service-reads/reminder-reads";
import { clock, HOUR, MIN, SECOND } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { deleteFromMemoryAndTodoItems } from "../../host/acts/deletion-door";
import {
  deletionThreadReads,
  readLifeConversation,
} from "../../host/life-thread/life-thread";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import * as zones from "../../memory/time/zone-store";
import * as push from "../../phone-push/voice-server-push";
import { ReminderAnswer } from "../../wire/main-session-wire";
import { tick } from "../agent-service-cycle";
import { register } from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import { blankThreadEntries } from "../store/thread-writes";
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
import { messageOf } from "./main-session-prompt";
import { type TurnState, turnsIn } from "./main-session-turn-state";
import { answerReminder, ringDueReminders } from "./reminders";
import { startThreadPushRetries } from "./thread-pushes";

// His reminders from his words to his Done: set, rung by code, answered, put off, changed, stopped, late, travelled with and
// deleted. Made-up words.

let zone = "Europe/Paris";
let pushes: Mock<typeof push.notifyPhone>;
let zoned: Mock<typeof zones.zoneNow>;

beforeEach(() => {
  zone = "Europe/Paris";
  pushes = spyOn(push, "notifyPhone").mockResolvedValue(true);
  zoned = spyOn(zones, "zoneNow").mockImplementation(() => zone);
});
afterEach(() => {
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
    id,
    revision: r?.revision ?? 1,
    ring: r?.ring ?? 1,
    ...more,
  });
};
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
  expect(ten.before?.schedule.at).toBe("2026-11-18T09:00");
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
  expect(state.acts).toEqual([
    { kind: "done", what: "Reminder set: Take your vitamins" },
  ]);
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
  const { text } = messageOf(db, { words: "done" }, next);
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
    expect(told.next).toContain(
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
    expect(pushes).toHaveBeenCalledTimes(1);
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
  ringsIn(agentService, id, 12);
  expect(reminderById(db, id)?.state).toBe("done");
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
