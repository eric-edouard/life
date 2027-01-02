import { afterEach, describe, expect, test } from "bun:test";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { readEntrySounds } from "../../agent-service-reads/entry-sounds";
import {
  isEntryUnderWay,
  threadEntriesAskedIn,
} from "../../agent-service-reads/thread-reads";
import { clock, MIN } from "../../core/clock";
import { keepSound } from "../../core/notification-sounds";
import { requestedWorkSince, setSettings } from "../../core/settings";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import { CUT_BY_RESTART } from "../../wire/main-session-wire";
import { endTurnsCutByRestart } from "../agent-turns/recover-agent-turns";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  ahead,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import {
  answerFollowUp,
  deliverPart,
  setReplySound,
} from "./follow-up-answers";
import { askLife, stopMainSession } from "./main-session";
import { carriedOf } from "./main-session-fresh";
import { STOPPED } from "./main-turn-end";
import { followEntry } from "./thread-entries";

// A long comparison of two made-up offers stays open while the owner keeps talking. Every case runs with requests-only
// mode on, then off.

afterEach(() => setSettings({ agentService: null }));

/** A fixture whose worker holds an event from before the boundary: it must stay dormant while the mode is on. */
const opened = async (
  isRequestsOnly: boolean
): Promise<{ t: TestAgentService; worker: string }> => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  const t = setup();
  const worker = await t.waiting();
  t.queue(worker, "stale-news");
  advance(30 * MIN);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
      ...(isRequestsOnly ? { requestedWorkSince: ahead(0) } : {}),
    },
  });
  advance(MIN);
  t.agentService.runtimes.claude = t.fake.runtime;
  expect(requestedWorkSince() !== undefined).toBe(isRequestsOnly);
  return { t, worker };
};

const stored = (t: TestAgentService): ReturnType<typeof threadEntriesAskedIn> =>
  threadEntriesAskedIn(t.agentService.db, "", "9999");

/** One ask of his through a phone that may leave. */
const asking = (
  t: TestAgentService,
  key: string,
  words: string,
  continues?: number
): {
  end: Promise<MainSessionAnswer>;
  leave: () => void;
  lines: MainSessionLine[];
} => {
  const lines: MainSessionLine[] = [];
  const left = new AbortController();
  const end = askLife(
    t.agentService,
    { continues, key, words },
    (l) => {
      lines.push(l);
    },
    left.signal
  );
  return { end, leave: () => left.abort(), lines };
};

const COMPARE = "Compare the Alder and Birch offers";
const FLIGHT = "What time is my flight?";

/** The comparison open on a long tool call, as the model's session `ref` and its turn. */
const comparing = async (t: TestAgentService) => {
  const compare = asking(t, "compare", COMPARE);
  await flush();
  const said = t.fake.said.at(-1);
  expect(said?.message).toContain(COMPARE);
  const ref = said?.ref ?? "";
  const call = { id: "long", kind: "working", title: "shell" } as const;
  t.fake.hear(ref, { ...call, state: "in_progress" });
  const main = agentInRole(t.agentService.db, "main")?.id ?? "";
  const turn = openTurn(t.agentService.db, main)?.id ?? 0;
  return {
    ...compare,
    ref,
    release: () => t.fake.hear(ref, { ...call, state: "completed" }),
    turn,
  };
};

const entryOf = (t: TestAgentService, words: string) =>
  stored(t).find((e) => e.words === words);

describe.each([true, false])("requests-only %p", (isRequestsOnly) => {
  test("a question asked while the comparison runs is answered on its own entry before it ends, and kept there", async () => {
    const { t, worker } = await opened(isRequestsOnly);
    const before = t.turns(worker).length;
    await wakeDue(t.agentService);
    // Work from before the boundary stays dormant under requests-only.
    expect(t.turns(worker).length > before).toBe(!isRequestsOnly);

    const compare = await comparing(t);
    const flight = asking(t, "flight", FLIGHT);
    await flush();
    const entry = entryOf(t, FLIGHT)?.id ?? 0;
    expect(t.fake.steered.at(-1)?.text).toContain(`Entry: ${entry}`);
    await answerFollowUp(
      t.agentService,
      compare.turn,
      entry,
      "Your flight is at 18:40."
    );
    expect(await flight.end).toMatchObject({
      entry,
      kind: "reply",
      text: "Your flight is at 18:40.",
    });
    // The comparison is still open, and the answer already stands in the thread.
    expect(
      openTurn(
        t.agentService.db,
        agentInRole(t.agentService.db, "main")?.id ?? ""
      )?.id
    ).toBe(compare.turn);
    expect(entryOf(t, FLIGHT)).toMatchObject({
      answer: "Your flight is at 18:40.",
      replyEntry: null,
    });
    expect(entryOf(t, COMPARE)?.answered_at).toBeNull();
    // Once, and only to a follow-up of this turn.
    for (const wrong of [entry, entryOf(t, COMPARE)?.id ?? 0, 999]) {
      await expect(
        answerFollowUp(t.agentService, compare.turn, wrong, "Again")
      ).rejects.toThrow("Not done");
    }
    compare.release();
    t.fake.hear(compare.ref, { kind: "words", text: "Alder is cheaper." });
    t.fake.exit(compare.ref);
    expect(await compare.end).toMatchObject({ text: "Alder is cheaper." });
    expect(entryOf(t, FLIGHT)?.answer).toBe("Your flight is at 18:40.");
    // The same key again replays the stored answer, with no other entry's reply.
    const again = asking(t, "flight", FLIGHT);
    expect(await again.end).toMatchObject({ text: "Your flight is at 18:40." });
  });

  test("the comparison works on past every old bound, shown as under way", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    advance(47 * MIN);
    await flush();
    const entry = entryOf(t, COMPARE)?.id ?? 0;
    expect(isEntryUnderWay(t.agentService.db, entry)).toBe(true);
    expect(t.fake.stopped).toEqual([]);
    compare.release();
    t.fake.hear(compare.ref, { kind: "words", text: "Alder." });
    t.fake.exit(compare.ref);
    expect(await compare.end).toMatchObject({ kind: "reply", text: "Alder." });
    expect(isEntryUnderWay(t.agentService.db, entry)).toBe(false);
  });

  test("words the runtime refuses stay queued and stoppable, and go in once at the next step", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    t.fake.isSteerless = true;
    const flight = asking(t, "flight", FLIGHT);
    const dropped = asking(t, "dropped", "And the weather?");
    await flush();
    expect(flight.lines.at(-1)).toEqual({ kind: "status", state: "queued" });
    await stopMainSession(t.agentService, "dropped");
    expect(await dropped.end).toMatchObject({ kind: "error", what: STOPPED });
    // Stopping one that waited leaves the comparison alone.
    expect(entryOf(t, COMPARE)?.answered_at).toBeNull();
    t.fake.isSteerless = false;
    compare.release();
    await flush();
    const given = t.fake.steered.filter((s) => s.text.includes(FLIGHT));
    expect(given).toHaveLength(1);
    expect(flight.lines.at(-1)).toMatchObject({ kind: "thinking" });
    t.fake.hear(compare.ref, { kind: "words", text: "18:40, and Alder." });
    t.fake.exit(compare.ref);
    await Promise.all([compare.end, flight.end]);
    expect(entryOf(t, COMPARE)?.replyEntry).toBe(entryOf(t, FLIGHT)?.id ?? 0);
  });

  test("words the runtime never confirmed are given once, and never pass as answered", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    let tries = 0;
    t.fake.duringSteer = () => {
      tries += 1;
      return Promise.reject(new Error("did not answer"));
    };
    const flight = asking(t, "flight", FLIGHT);
    await flush();
    compare.release();
    await flush();
    t.fake.hear(compare.ref, { kind: "words", text: "Alder." });
    t.fake.exit(compare.ref);
    await compare.end;
    expect(tries).toBe(1);
    expect(await flight.end).toMatchObject({ kind: "error" });
    expect(entryOf(t, FLIGHT)?.error).toContain("may not have got this");
  });

  test("a phone that left is told of the outcome once; one that hears it is not", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    compare.leave();
    const entry = entryOf(t, COMPARE)?.id ?? 0;
    t.fake.hear(compare.ref, { kind: "words", text: "Alder." });
    t.fake.exit(compare.ref);
    expect(await compare.end).toMatchObject({ text: "Alder." });
    const owed = () =>
      readUnsentThreadPushes(t.agentService.db).map((p) => [p.entryId, p.kind]);
    expect(owed()).toEqual([[entry, "thread.answered"]]);
    const heard = asking(t, "thanks", "Thanks");
    await flush();
    const ref = t.fake.said.at(-1)?.ref ?? "";
    t.fake.hear(ref, { kind: "words", text: "Any time." });
    t.fake.exit(ref);
    await heard.end;
    expect(owed()).toEqual([[entry, "thread.answered"]]);
  });

  test("his Stop ends the comparison and nothing is published for it after", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    const flight = asking(t, "flight", FLIGHT);
    await flush();
    const entry = entryOf(t, FLIGHT)?.id ?? 0;
    const late = answerFollowUp(
      t.agentService,
      compare.turn,
      entry,
      "Too late."
    );
    await stopMainSession(
      t.agentService,
      isRequestsOnly ? "flight" : "compare"
    );
    await expect(late).rejects.toThrow("Not done");
    expect(await compare.end).toMatchObject({ what: STOPPED });
    expect(await flight.end).toMatchObject({ what: STOPPED });
    expect(entryOf(t, FLIGHT)).toMatchObject({ answer: null, error: STOPPED });
  });

  test.each([true, false])(
    "a restart ends every ask together and Continue sees each interruption once (session gone: %p)",
    async (isGone) => {
      const { t } = await opened(isRequestsOnly);
      await comparing(t);
      asking(t, "flight", FLIGHT);
      await flush();
      const runs = t.fake.said.length;
      const db = openAgentServiceStore(t.path);
      const restarted = { ...t.agentService, db };
      endTurnsCutByRestart(restarted);
      endTurnsCutByRestart(restarted);
      const all = threadEntriesAskedIn(db, "", "9999");
      expect(all.map((e) => [e.words, e.error, e.answered_at])).toEqual([
        [COMPARE, CUT_BY_RESTART, clock().toISOString()],
        [FLIGHT, CUT_BY_RESTART, clock().toISOString()],
      ]);
      expect(readUnsentThreadPushes(db).map((p) => p.kind)).toEqual([
        "thread.failed",
        "thread.failed",
      ]);
      // The phone's retry under its key hears the interruption: nothing runs again by itself.
      expect(
        await askLife(
          restarted,
          { key: "compare", words: COMPARE },
          () => undefined
        )
      ).toMatchObject({ code: "interrupted", what: CUT_BY_RESTART });
      expect(t.fake.said).toHaveLength(runs);
      // His Continue is new words of his, told what was cut.
      for (const s of t.fake.sessions.values()) {
        s.running = false;
      }
      if (isGone) t.fake.sessions.clear();
      const first = all[0]?.id ?? 0;
      asking({ ...t, agentService: restarted }, "go", "Continue", first);
      await flush();
      const said = t.fake.said.at(-1);
      expect(t.fake.said).toHaveLength(runs + 1);
      expect(said?.message.includes("carried_exchanges")).toBe(isGone);
      expect(said?.message).toContain("interrupted_asks");
      for (const words of [COMPARE, FLIGHT]) {
        expect(said?.message.split(words)).toHaveLength(2);
      }
      expect(said?.message).toContain("Continue");
      db.close();
    }
  );

  test("deliverPart persists a follows entry mid-turn, queues push when away, and settles the opening ask cleanly without duplicating Part 1", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    const rootEntry = entryOf(t, COMPARE)?.id ?? 0;

    // Phone is watching: delivering Part 1 persists a follows entry under the opening ask, streams it live to hearers, and queues no push.
    const part1 = await deliverPart(
      t.agentService,
      compare.turn,
      "Part 1: Alder costs 120."
    );
    expect(entryOf(t, COMPARE)?.answered_at).toBeNull();
    expect(compare.lines).toContainEqual({
      kind: "words",
      text: "Part 1: Alder costs 120.",
    });
    const followed1 = stored(t).find((e) => e.id === part1.delivered);
    expect(followed1).toMatchObject({
      answer: "Part 1: Alder costs 120.",
      follows: rootEntry,
      words: null,
    });
    expect(readUnsentThreadPushes(t.agentService.db)).toEqual([]);

    // Phone backgrounds/leaves: delivering Part 2 queues a thread.answered push for the new follows entry.
    compare.leave();
    const part2 = await deliverPart(
      t.agentService,
      compare.turn,
      "Part 2: Birch costs 150."
    );
    expect(
      readUnsentThreadPushes(t.agentService.db).map((p) => [p.entryId, p.kind])
    ).toEqual([[part2.delivered, "thread.answered"]]);

    // Final reply settles the opening ask cleanly without duplicating Part 1 or Part 2.
    compare.release();
    t.fake.hear(compare.ref, { kind: "words", text: "Go with Alder." });
    t.fake.exit(compare.ref);
    expect(await compare.end).toMatchObject({
      entry: rootEntry,
      kind: "reply",
      text: "Go with Alder.",
    });
    expect(entryOf(t, COMPARE)?.answer).toBe("Go with Alder.");
    const deliveredRows = stored(t).filter((e) => e.follows === rootEntry);
    expect(deliveredRows.map((e) => e.answer)).toEqual([
      "Part 1: Alder costs 120.",
      "Part 2: Birch costs 150.",
    ]);

    // Refused once the turn has ended.
    await expect(
      deliverPart(t.agentService, compare.turn, "Too late.")
    ).rejects.toThrow("Not done");

    // Fresh-session carry labels main-session delivered parts as answered, never postedByAgent,
    // while untrusted peer replies (kind = null, turn_id = null) stay postedByAgent.
    followEntry(
      t.agentService.db,
      rootEntry,
      { refs: [], text: "Untrusted peer reply." },
      null
    );
    const carried = carriedOf(t.agentService.db, Number.MAX_SAFE_INTEGER);
    expect(carried).toContain('"answered":"Part 1: Alder costs 120."');
    expect(carried).not.toContain('"postedByAgent":"Part 1: Alder costs 120."');
    expect(carried).toContain('"postedByAgent":"Untrusted peer reply."');
    expect(carried).not.toContain('"answered":"Untrusted peer reply."');
  });

  test("answer-sound: the final reply, a part and a follow-up each keep their own; one with none keeps none", async () => {
    const { t } = await opened(isRequestsOnly);
    const { db } = t.agentService;
    const [chime, drop, knock] = await Promise.all(
      ["Chime", "Drop", "Knock"].map((name) =>
        keepSound(name, { canReadFiles: false })
      )
    );
    const compare = await comparing(t);
    asking(t, "flight", FLIGHT);
    await flush();
    const flight = entryOf(t, FLIGHT)?.id ?? 0;
    await answerFollowUp(
      t.agentService,
      compare.turn,
      flight,
      "18:40.",
      "Drop"
    );
    const part = await deliverPart(
      t.agentService,
      compare.turn,
      "Alder costs 120.",
      "Knock"
    );
    await deliverPart(t.agentService, compare.turn, "Birch costs 150.");
    await expect(
      setReplySound(t.agentService, compare.turn, "Kazoo")
    ).rejects.toThrow('no sound "Kazoo"');
    await setReplySound(t.agentService, compare.turn, "Marimba");
    await setReplySound(t.agentService, compare.turn, "Chime");
    compare.release();
    t.fake.hear(compare.ref, { kind: "words", text: "Go with Alder." });
    t.fake.exit(compare.ref);
    await compare.end;
    expect(readEntrySounds(db)).toEqual(
      new Map([
        [flight, drop ?? ""],
        [part.delivered, knock ?? ""],
        [entryOf(t, COMPARE)?.id ?? 0, chime ?? ""],
      ])
    );
    // For that one reply alone.
    await expect(
      setReplySound(t.agentService, compare.turn, "Chime")
    ).rejects.toThrow("Not done");
  });

  test("deliverPart refuses delivery after his Stop", async () => {
    const { t } = await opened(isRequestsOnly);
    const compare = await comparing(t);
    const rootEntry = entryOf(t, COMPARE)?.id ?? 0;
    const late = deliverPart(
      t.agentService,
      compare.turn,
      "Part 1 after stop."
    );
    await stopMainSession(t.agentService, "compare");
    await expect(late).rejects.toThrow("Not done");
    expect(await compare.end).toMatchObject({ what: STOPPED });
    expect(stored(t).filter((e) => e.follows === rootEntry)).toEqual([]);
  });
});
