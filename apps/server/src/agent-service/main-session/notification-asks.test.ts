import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import * as moves from "../../agent-service-reads/move-read";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { clock } from "../../core/clock";
import { setSettings } from "../../core/settings";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  CUT_BY_RESTART,
  MainSessionAsk,
  QUESTION_CLOSED,
} from "../../wire/main-session-wire";
import { reconcileAgentService } from "../agent-turns/recover-agent-turns";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { answerFollowUp } from "./follow-up-answers";
import { askLife } from "./main-session";
import { faceIdInAppOf } from "./main-session-turn-state";
import { COULD_NOT_START } from "./main-turn-end";
import { askEntryOf, openEntry } from "./thread-entries";

// He taps an answer to Life's question in a notification (`fromNotification`): nobody watches the chat, so each ending
// owes his phone one push, whoever listens, and a question that no longer waits refuses the tap. Made-up words.

/** The entry whose question he answers. */
const ASKING = 5;
const KEY = questionAskKeyOf(ASKING);
const TAP = { fromNotification: true, key: KEY, words: "Train" } as const;
const CHAT_TAP = { key: KEY, words: "Train" };
const CHANGED = { key: questionAskKeyOf(ASKING, 1), words: "Car" };
const CLOSED = {
  code: "question_closed",
  kind: "error",
  what: QUESTION_CLOSED,
} as const;

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  // Only questions asked since they stayed tappable count, his replies to them too.
  advance(Date.parse("2026-12-24T10:00:00Z") - clock().getTime());
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  seeding(t.agentService.db).run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at) values (?, '2026-12-24T09:00:00Z', 'Plan Saturday', ?, '2026-12-24T09:00:05Z')",
    [
      ASKING,
      'Train or car?\n\n```life:question\n{"answers":["Train","Car"]}\n```\n',
    ]
  );
});
afterEach(() => setSettings({ agentService: null }));

type Asked = Parameters<typeof askLife>[1];
/** His ask, its stream open to the end: he is a listener throughout. */
const ask = (
  a: Asked,
  hear: (l: MainSessionLine) => void = () => undefined,
  agentService = t.agentService
) => askLife(agentService, a, hear);

const entryOf = (key: string, { db } = t.agentService) => {
  const e = askEntryOf(db, key);
  if (!e) {
    throw new Error(`no entry under ${key}`);
  }
  return e;
};
/** The pushes owed, by entry. */
const owed = ({ db } = t.agentService) =>
  readUnsentThreadPushes(db).map(({ entryId, kind }) => ({ entryId, kind }));

/** The running turn says `text` and ends. */
const answered = async (text: string) => {
  await flush();
  const ref = t.fake.said.at(-1)?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text });
  t.fake.exit(ref);
};
const runningTurn = () =>
  openTurn(t.agentService.db, agentInRole(t.agentService.db, "main")?.id ?? "")
    ?.id;

/** The helper started again on the same store. */
const restarted = async () => {
  const agentService = {
    ...t.agentService,
    db: openAgentServiceStore(t.path),
  };
  await reconcileAgentService(agentService);
  return agentService;
};

describe("away-ask-always-told: every ending owes one push", () => {
  test("a normal end with its stream open", async () => {
    const tap = ask(TAP);
    await answered("Train it is.");
    expect(await tap).toMatchObject({ kind: "reply", text: "Train it is." });
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.answered" },
    ]);
  });

  test("an unmarked ask with a listener owes nothing", async () => {
    const tap = ask(CHAT_TAP);
    await answered("Train it is.");
    expect(await tap).toMatchObject({ kind: "reply" });
    expect(owed()).toEqual([]);
  });

  test("refused before the turn, its account unavailable: ended, told, and never called closed", async () => {
    t.agentService.runtimes = {};
    const refused = await ask(TAP);
    expect(refused).toMatchObject({ kind: "error" });
    expect(refused).not.toMatchObject({ code: "question_closed" });
    expect(entryOf(KEY).answered_at).not.toBeNull();
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.failed" },
    ]);
    // Its retry hears the same end, never "closed", and owes nothing more.
    expect(await ask(TAP)).toEqual(refused);
    expect(owed()).toHaveLength(1);
  });

  test("refused before the turn, unmarked: left open for a retry, as before", async () => {
    t.agentService.runtimes = {};
    expect(await ask(CHAT_TAP)).toMatchObject({ kind: "error" });
    expect(entryOf(KEY).answered_at).toBeNull();
    expect(owed()).toEqual([]);
  });

  test("a throw before the prompt", async () => {
    using moving = spyOn(moves, "moveOn").mockImplementation(() => {
      throw new Error("made-up failure");
    });
    expect(await ask(TAP)).toMatchObject({
      kind: "error",
      what: COULD_NOT_START,
    });
    expect(moving).toHaveBeenCalled();
    expect(entryOf(KEY).answered_at).not.toBeNull();
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.failed" },
    ]);
  });

  test("sent into a running turn: told once, under the message holding the answer", async () => {
    const chat = ask({ key: "chat", words: "Plan Saturday" });
    await flush();
    const tap = ask(TAP);
    await answered("Saturday, by train.");
    expect(await tap).toMatchObject({ text: "Saturday, by train." });
    await chat;
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.answered" },
    ]);
  });

  test("answered on its own entry while the turn it steered goes on", async () => {
    const chat = ask({ key: "chat", words: "Plan Saturday" });
    await flush();
    const tap = ask(TAP);
    await flush();
    const { id } = entryOf(KEY);
    await answerFollowUp(t.agentService, runningTurn(), id, "Train, noted.");
    expect(await tap).toMatchObject({ kind: "reply", text: "Train, noted." });
    await answered("All planned.");
    await chat;
    expect(owed()).toEqual([{ entryId: id, kind: "thread.answered" }]);
  });

  test("a restart after `received`, before any turn: ended at the start, once; an unmarked one stays open", async () => {
    // The process died right after the write that opens each entry.
    const id = openEntry(t.agentService.db, TAP);
    const chat = openEntry(t.agentService.db, { key: "chat", words: "Later" });
    const again = await restarted();
    expect(entryOf(KEY, again)).toMatchObject({ error: CUT_BY_RESTART, id });
    expect(entryOf("chat", again)).toMatchObject({
      answered_at: null,
      id: chat,
    });
    expect(owed(again)).toEqual([{ entryId: id, kind: "thread.failed" }]);
    const settledAt = entryOf(KEY, again).answered_at;
    await reconcileAgentService(again);
    expect(entryOf(KEY, again).answered_at).toBe(settledAt);
    // His phone's retry hears that end; nothing runs twice.
    expect(await ask(TAP, undefined, again)).toMatchObject({ kind: "error" });
    expect(t.fake.said).toEqual([]);
    again.db.close();
  });

  test("a restart while its turn runs: one push", async () => {
    const tap = ask(TAP);
    await flush();
    const again = await restarted();
    expect(owed(again)).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.failed" },
    ]);
    again.db.close();
    await answered("Too late.");
    await tap;
  });
});

describe("closed-question-refused", () => {
  test("a stored open entry is its own ask, not another reply: a marked retry runs it and is told, an unmarked one runs it", async () => {
    const { runtimes } = t.agentService;
    t.agentService.runtimes = {};
    await ask(CHAT_TAP);
    expect(entryOf(KEY).answered_at).toBeNull();
    t.agentService.runtimes = runtimes;
    const tap = ask(TAP);
    await answered("Train it is.");
    expect(await tap).toMatchObject({ kind: "reply", text: "Train it is." });
    // Marked on the reused entry too.
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.answered" },
    ]);
  });

  test("the unmarked retry of a stored open entry runs, and owes nothing", async () => {
    const { runtimes } = t.agentService;
    t.agentService.runtimes = {};
    await ask(CHAT_TAP);
    t.agentService.runtimes = runtimes;
    const tap = ask(CHAT_TAP);
    await answered("Train it is.");
    expect(await tap).toMatchObject({ kind: "reply" });
    expect(owed()).toEqual([]);
  });

  test("a tap on an ask already running joins it, and is told", async () => {
    const chat = ask(CHAT_TAP);
    await flush();
    const tap = ask(TAP);
    await answered("Train it is.");
    expect(await tap).toEqual(await chat);
    expect(t.fake.said).toHaveLength(1);
    expect(owed()).toEqual([
      { entryId: entryOf(KEY).id, kind: "thread.answered" },
    ]);
  });

  test("the same key and words replay the stored answer, in this process and after a restart, asked and told once", async () => {
    const tap = ask(TAP);
    await answered("Train it is.");
    const first = await tap;
    expect(await ask(TAP)).toEqual(first);
    const again = await restarted();
    expect(await ask(TAP, undefined, again)).toMatchObject({
      kind: "reply",
      text: "Train it is.",
    });
    expect(owed(again)).toHaveLength(1);
    expect(t.fake.said).toHaveLength(1);
    again.db.close();
  });

  test("an answer he changed since refuses the old tap, kept in memory or not; his change itself is taken", async () => {
    const tap = ask(TAP);
    await answered("Train it is.");
    await tap;
    const changed = ask(CHANGED);
    await answered("Car, then.");
    expect(await changed).toMatchObject({ kind: "reply", text: "Car, then." });
    expect(await ask(TAP)).toEqual(CLOSED);
    const again = await restarted();
    expect(await ask(TAP, undefined, again)).toEqual(CLOSED);
    // From the chat the same key still replays what was said.
    expect(await ask(CHAT_TAP, undefined, again)).toMatchObject({
      text: "Train it is.",
    });
    again.db.close();
  });

  test("a new tap on a question already answered opens nothing; the chat's own still does", async () => {
    const first = ask(CHAT_TAP);
    await answered("Train it is.");
    await first;
    const late = { ...CHANGED, fromNotification: true } as const;
    const lines: MainSessionLine[] = [];
    expect(
      await ask(late, (l) => {
        lines.push(l);
      })
    ).toEqual(CLOSED);
    expect(lines).toEqual([]);
    expect(askEntryOf(t.agentService.db, CHANGED.key)).toBeNull();
    expect(owed()).toEqual([]);
    const chat = ask(CHANGED);
    await answered("Car, then.");
    expect(await chat).toMatchObject({ kind: "reply", text: "Car, then." });
  });

  test("another answer already given in the chat under the same key refuses the tap as closed, running or ended; the chat hears its own reason", async () => {
    const car = ask({ ...CHAT_TAP, words: "Car" });
    await flush();
    expect(await ask(TAP)).toEqual(CLOSED);
    await answered("Car, then.");
    await car;
    expect(await ask(TAP)).toEqual(CLOSED);
    expect(await ask(CHAT_TAP)).toEqual({
      kind: "error",
      what: "Not done: this key asked other words.",
    });
    expect(entryOf(KEY)).toMatchObject({ answer: "Car, then.", words: "Car" });
    expect(owed()).toEqual([]);
  });

  test("an answer he deleted since refuses the tap as closed; the chat hears its own reason", async () => {
    const chat = ask(CHAT_TAP);
    await answered("Train it is.");
    await chat;
    blankThreadEntries(
      t.agentService.db,
      [entryOf(KEY).id],
      [],
      clock().toISOString()
    );
    expect(await ask(TAP)).toEqual(CLOSED);
    expect(await ask(CHAT_TAP)).toEqual({
      kind: "error",
      what: "This ask was deleted.",
    });
  });

  test.each([
    ["he answered otherwise since", CHANGED, "Car, then."],
    [
      "Life settled the question since",
      { key: "chat", words: "Anything new?" },
      `\`\`\`life:question\n${JSON.stringify({ settles: [{ entry: ASKING, how: "He booked the train." }] })}\n\`\`\`\n`,
    ],
  ])(
    "an answer left open by an unavailable account is refused once %s",
    async (_, since, answer) => {
      const { runtimes } = t.agentService;
      t.agentService.runtimes = {};
      await ask(CHAT_TAP);
      expect(entryOf(KEY).answered_at).toBeNull();
      t.agentService.runtimes = runtimes;
      const later = ask(since);
      await answered(answer);
      expect(await later).toMatchObject({ kind: "reply" });
      expect(await ask(TAP)).toEqual(CLOSED);
      expect(t.fake.said).toHaveLength(1);
      expect(owed()).toEqual([]);
    }
  );

  test("a key that names no question is refused, and the mark goes only with words and a key", async () => {
    expect(await ask({ ...TAP, key: "some-key" })).toEqual(CLOSED);
    expect(MainSessionAsk.safeParse(TAP).success).toBe(true);
    for (const bad of [
      { fromNotification: true, words: "Train" },
      { fromNotification: true, key: KEY },
      { fromNotification: true, key: KEY, stop: true },
    ]) {
      expect(MainSessionAsk.safeParse(bad).success).toBe(false);
    }
  });
});

test.each([
  [
    "refused: the next turn answers it",
    false,
    { kind: "reply", text: "Train, then." },
    "thread.answered",
  ],
  [
    "taken: it fails visibly instead of vanishing into the settled reply",
    true,
    {
      kind: "error",
      what: "Life may not have got this. Send it again if it still matters.",
    },
    "thread.failed",
  ],
] as const)(
  "a tap whose steer answers after the turn ended is %s, told once",
  async (_, isTaken, expected, pushKind) => {
    const chat = ask({ key: "chat", words: "Plan Saturday" });
    await flush();
    const onItsWay = Promise.withResolvers<void>();
    using steering = spyOn(t.fake.runtime, "steer").mockImplementation(
      async () => {
        await onItsWay.promise;
        return isTaken;
      }
    );
    const tap = ask(TAP);
    await flush();
    await answered("All planned.");
    await chat;
    expect(steering).toHaveBeenCalledTimes(1);
    expect(entryOf(KEY).answered_at).toBeNull();
    expect(owed()).toEqual([]);
    onItsWay.resolve();
    if (expected.kind === "reply") {
      await answered(expected.text);
    }
    expect(await tap).toMatchObject(expected);
    expect(entryOf(KEY).answered_at).not.toBeNull();
    expect(owed()).toEqual([{ entryId: entryOf(KEY).id, kind: pushKind }]);
  }
);

test("a Face ID check is never offered inline to a tap from a notification", async () => {
  for (const [a, isInline] of [
    [{ inApp: true, key: "chat", words: "Hello" }, true],
    [{ ...TAP, inApp: true }, false],
  ] as const) {
    const end = ask(a);
    await flush();
    expect(faceIdInAppOf(t.agentService, runningTurn()) !== undefined).toBe(
      isInline
    );
    await answered("Done.");
    await end;
  }
});
