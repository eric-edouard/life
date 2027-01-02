import {
  afterEach,
  describe,
  expect,
  test as it,
  mock,
  onTestFinished,
  spyOn,
} from "bun:test";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { activeAssignmentOfMatter } from "../../agent-service-reads/matter-wake-reads";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import { endedAsksBefore } from "../../agent-service-reads/thread-history-reads";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { clock, HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import type { EventChannel } from "../../events/event-channels";
import {
  CONVERSATION_RECORDED,
  EVENT_CHANNELS,
  PAYMENT_BOOKED,
  STAY_ARRIVED,
} from "../../events/event-channels";
import type { ListenedSource } from "../../events/events";
import { OWNER_REQUEST_ANSWERED } from "../../events/events";
import {
  lookForMatterWaits,
  openWatchesOf,
} from "../../host/matters/matter-waits";
import { CHAT_MARKS } from "../../host/messaging/chat-marks";
import * as ownerState from "../../host/owner-requests/owner-state";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import {
  deliveriesFileOf,
  recordMatterDelivered,
} from "../../memory/matters/matter-delivery";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { indexFileOf } from "../../memory/matters/matter-index";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import {
  CORRECTIONS,
  INFERRED,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import type { SourceEvent } from "../../records/source";
import { fakeMessaging } from "../../test-data/messaging-fake";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { RUN_FAILURE } from "../../wire/main-session-wire";
import { tick } from "../agent-service-cycle";
import { reconcileAgentService } from "../agent-turns/recover-agent-turns";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import type { RunEnd } from "../contracts/contract";
import { checkPendingOwnerRequests } from "../owner-requests/gate";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import {
  advance,
  ahead,
  ANA,
  asgOf,
  chatSource,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { pollMatterWakes, routeMatterWakes } from "./arrival-route";
import { steerRunningTurns } from "./steer-running-turns";

// His `direct` on a person ("Start work on new messages immediately") is a request for each new message of theirs
// (`isStandingAskOf`, the owner's incidents of 22 Dec 2026): under requests-only one of them starts a worker, and nobody
// else's does. Made-up people; the messages and turns are opened from their stores, as live.

const sources = await import("../../memory/units/sources");

/** For a case of several turns, each through the real tick, on a busy Mac. */
const SLOW = 30_000;
const PARENT = "person:test-ana";
const CALL = "matter_00000000e101";
const DIVORCE = "matter_00000000e102";

afterEach(() => {
  mock.restore();
  for (const f of [
    MATTER_LOG,
    indexFileOf(MATTER_LOG),
    deliveriesFileOf(MATTER_LOG),
    INSTRUCTIONS,
    CORRECTIONS,
    INFERRED,
    ...["", "-wal", "-shm"].map((x) => `${storeFiles().file}${x}`),
  ]) {
    rmSync(f, { force: true });
  }
});

/** The chat's messages in their store. */
const stored: SourceEvent[] = [];
const refOf = (n: number) => `msg:line|line:!parent/${n}`;

/** Message `n`, written now by `sender` ("me" for his own). */
const write = (
  n: number,
  sender = "Test Ana",
  text = "Remember to call her"
) => {
  const event: SourceEvent = {
    at: clock().toISOString(),
    chat: ANA.chat,
    files: [],
    fromMe: sender === "me",
    id: `line:!parent/${n}`,
    sender,
    source: "line",
    text,
  };
  stored.push(event);
  return { at: event.at, channel: "line", quote: text, ref: refOf(n) };
};

/** Turn `n` of a recorded talk, spoken now; `basis` null: the voice server hasn't settled whose voice it is. */
const say = (n: number, basis: "recognized" | null, person = "test-ana") => {
  const at = clock().toISOString();
  const store = openStore();
  voiceDbOf(store).run(
    `insert into turns (job_id, turn_index, conversation_id, start_at, end_at, person_id, person_name, is_owner, speaker_basis)
     values ('job-1', ?, 'c1', ?, ?, ?, 'Test Ana', 0, ?)`,
    [n, at, at, person, basis]
  );
  store.close();
  return {
    at,
    channel: "voice",
    quote: "Call the lawyer",
    ref: `job-1:${n}@${at}`,
  };
};

type Ref = ReturnType<typeof write>;

const direct = (scope = PARENT) =>
  appendOwnerInstruction({
    effect: "direct",
    said: "get on it whenever Ana asks for something",
    scope,
    text: "Start work on Ana's new messages immediately.",
  });

/** The ids opened one by one from the chat's store. */
const opened: string[] = [];
const chatStore: ListenedSource = {
  ...chatSource(stored),
  messageAt: (id) => {
    opened.push(id);
    const e = stored.find((x) => x.id === id);
    return e && { first: e.at, last: e.at };
  },
  name: "line",
};

/** Life under requests-only, Draft my replies off unless `agentReplies`, its worker free. */
async function requestsOnly(o: { agentReplies?: boolean } = {}) {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  stored.length = 0;
  spyOn(sources, "enabledSources").mockReturnValue([chatStore]);
  opened.length = 0;
  const s = setup();
  s.agentService.sources = [chatStore];
  await s.waiting();
  advance(MIN);
  setSettings({
    agentService: { ...before.agentService, requestedWorkSince: ahead(0) },
    messaging: {
      ...before.messaging,
      agentReplies: o.agentReplies ?? false,
    },
  });
  advance(MIN);
  return s;
}

type Service = Awaited<ReturnType<typeof requestsOnly>>;

const seed = (source: Ref, over: Partial<MatterSeed> = {}) =>
  seedMatterEvents(
    [
      {
        at: source.at,
        delivery: "private",
        evidence: "strong",
        goal: "The owner has spoken to the lawyer",
        id: CALL,
        impact: "low",
        matterKey: "call-lawyer",
        origin: "inferred",
        people: [PARENT],
        primary: source,
        steps: [{ kind: "to_do", ref: source.ref }],
        title: "Call the lawyer",
        ...over,
      },
    ],
    MATTER_LOG
  );

/** The observer's later reading of matter `id`, citing `source`. */
const cite = (source: Ref, id = CALL) => {
  appendMatterEvent(
    {
      at: clock().toISOString(),
      by: "model",
      kind: "revised",
      materialChange: "none",
      matterId: id,
      refs: [source],
    },
    { evidence: new Map([[source.ref, { text: source.quote }]]) }
  );
};

/** One look for fresh observer news, as the agent service's tick takes it: his matters and their marks from their files. */
const poll = (s: Service) =>
  pollMatterWakes(s.agentService, readPeopleOnce(), { units: [], wakes: [] });

/** He deletes message `n`. */
const deleteMessage = (n: number) =>
  recordCorrection({
    at: clock().toISOString(),
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: [refOf(n)],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });

const workerOf = (s: Service, id = CALL) =>
  activeAssignmentOfMatter(s.agentService.db, id);

/** What the claim's recheck still lets through of what is queued for the matter's worker. */
const admittedOf = (s: Service, id = CALL) => {
  const asg = workerOf(s, id);
  return asg
    ? requestedWakeOf(s.agentService.db, asg).events.map((e) => e.eventId)
    : [];
};

/** The worker's turn ends, then its reminder's. */
const endTurns = async (s: Service, id = CALL) => {
  const agent = workerOf(s, id)?.agent_id ?? "";
  for (let i = 0; i < 2; i++) {
    await s.end(agent);
    await flush();
  }
};

/** The waits listen from here: the first read of messages only marks where the chat stands. */
const hearFromNow = (s: Service) =>
  pollMessages(s.agentService, readPeopleOnce());

/** The worker's turn sets a wait on anyone's word in the chat, for `ms`, and ends. */
const waitFor = async (s: Service, ms: number) => {
  const own = workerOf(s);
  if (!own) {
    throw new Error("no worker holds the matter");
  }
  expect(
    await setAssignmentWakeConditions(s.agentService, own, {
      events: [ANA],
      reason: "their word",
      until: ahead(ms),
    })
  ).not.toHaveProperty("error");
  await s.end(own.agent_id);
  await flush();
};

/** Message `n`, heard by the wait its worker set, which the matter keeps as its watch (`matter-waits.ts`). */
const hear = (s: Service, n: number, sender: string) => {
  advance(MIN);
  const heard = write(n, sender, "Send me the file");
  const eventId = `${CALL}:watch:${heard.ref}`;
  routeMatterWakes(s.agentService, [
    {
      at: heard.at,
      eventId,
      matter: CALL,
      source: { at: heard.at, channel: "line", sourceRef: heard.ref },
      why: "watch",
    },
  ]);
  expect(admittedOf(s)).toEqual([eventId]);
  return { eventId, heard };
};

/** The watcher's look at the matters' waits, over `channels` and the chat, then the agent service's poll of what it found. */
const listen = async (s: Service, channels: EventChannel[] = []) => {
  const { wakes } = await lookForMatterWaits(clock(), {
    channels,
    cursorFile: join(s.dir, "matter-waits.json"),
    people: await readPeople(),
    sources: [chatStore],
  });
  await pollMatterWakes(s.agentService, readPeopleOnce(), { units: [], wakes });
  return wakes.map((w) => w.eventId);
};

/** The worker's wait ends with nothing said, `ms` on: the power of the turn that wakes it. */
const lapse = async (s: Service, ms: number) => {
  advance(ms);
  const until = readMatterById(CALL)?.watch?.until ?? "";
  routeMatterWakes(s.agentService, [
    {
      at: clock().toISOString(),
      eventId: `${CALL}:until:${until}`,
      matter: CALL,
      until,
      why: "until",
    },
  ]);
  return await nextPowerOf(s);
};

/** The power of the turn the tick after `ms` starts; none when it starts none. */
const nextPowerOf = async (s: Service, ms = MIN) => {
  const runs = s.fake.said.length;
  advance(ms);
  await tick(s.agentService, false);
  await flush();
  return s.fake.said.slice(runs).at(-1)?.power;
};

const idOf = (n: number, matter = CALL) => `${matter}:news:line:!parent/${n}`;

describe("a standing ask starts a worker under requests-only", () => {
  it("standing-ask-starts: a new request from a person with direct gets a worker, at full power, through the claim and the dispatch", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1));
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
    expect(await nextPowerOf(s)).toBe("full");
  });

  for (const level of ["asked", "high", "medium"] as const) {
    it(`A standing request can notify at a good moment under ${level}`, async () => {
      const s = await requestsOnly();
      setSettings({ preferences: { minInterruptImpact: level } });
      direct();
      seed(write(1));
      await poll(s);
      const worker = workerOf(s);
      if (!worker) throw new Error("Missing standing request worker");
      spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
        line: "available",
      });
      const card = await submitAgentRequest(s.agentService, worker, {
        ask: "Pick a day",
        context: "The call needs a date.",
        deadline: ahead(48 * HOUR),
        options: [
          { id: "tue", label: "Tuesday" },
          { id: "wed", label: "Wednesday" },
        ],
        push: "good_moment",
        question: "Which day suits you?",
        recommended: "tue",
        title: "Schedule the call",
      });
      await checkPendingOwnerRequests(s.agentService, clock());
      expect(readSubmittedRequestById(card.id)?.delivered).toMatchObject({
        rules: ["good moment"],
        isHisAsk: true,
        verdict: "deliver",
      });
      expect(card).not.toHaveProperty("quiet");
    });
  }

  it("standing-ask-unconfirmed-person: it starts though the matter names only someone Life can't confirm", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1), { people: ["person:inf_guess"] });
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
    expect(await nextPowerOf(s)).toBe("full");
  });

  for (const [basis, starts] of [
    ["recognized", true],
    [null, false],
  ] as const) {
    it(`standing-ask-voice: a recorded talk's speaker, settled ${starts}, ${starts ? "starts a worker" : "starts nothing"}`, async () => {
      const s = await requestsOnly();
      direct();
      const turn = say(3, basis);
      seed(turn);
      await poll(s);
      expect(admittedOf(s)).toEqual(starts ? [`${CALL}:news:${turn.ref}`] : []);
      expect(await nextPowerOf(s)).toBe(starts ? "full" : undefined);
    });
  }

  it("standing-ask-second-message: her next message on a started matter reaches its worker, running or idle", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1));
    await poll(s);
    expect(await nextPowerOf(s)).toBe("full");
    advance(MIN);
    cite(write(2));
    await poll(s);
    await steerRunningTurns(s.agentService);
    expect(s.fake.steered).toHaveLength(1);
    await endTurns(s);
    advance(MIN);
    cite(write(3));
    await poll(s);
    expect(admittedOf(s)).toContain(idOf(3));
    expect(await nextPowerOf(s)).toBe("full");
  });

  it("standing-ask-shown: Life having shown him the matter with her message in it starts its worker all the same", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1));
    recordMatterDelivered(
      [readMatterById(CALL)].flatMap((m) => m ?? []),
      clock().toISOString()
    );
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
  });

  it("standing-ask-heard-elsewhere: another assignment's wait having heard her message first takes nothing from the matter", async () => {
    const s = await requestsOnly();
    const other = await s.waiting();
    await hearFromNow(s);
    direct();
    advance(MIN);
    seed(write(1));
    await pollMessages(s.agentService, readPeopleOnce());
    expect(
      queuedEvents(s.agentService.db, asgOf(s.agentService, other)).map(
        (e) => e.event_id
      )
    ).toEqual(["line:!parent/1"]);
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
  });

  for (const reads of ["before", "during", "after"] as const) {
    it(
      `standing-ask-one-wake: a message the worker's own wait heard wakes it once, the observer reading it ${reads} that turn`,
      async () => {
        const s = await requestsOnly();
        direct();
        seed(write(1));
        await poll(s);
        expect(await nextPowerOf(s)).toBe("full");
        await waitFor(s, HOUR);
        const { heard } = hear(s, 2, "Test Ana");
        if (reads === "before") {
          cite(heard);
          await poll(s);
        }
        expect(await nextPowerOf(s, HOUR / 2)).toBe("full");
        if (reads === "during") {
          cite(heard);
          await poll(s);
          await steerRunningTurns(s.agentService);
        }
        expect(s.fake.steered).toHaveLength(0);
        await waitFor(s, 2 * HOUR);
        if (reads === "after") {
          cite(heard);
        }
        await poll(s);
        expect(admittedOf(s)).toEqual([]);
      },
      SLOW
    );
  }

  it(
    "standing-ask-heard-refused: her message heard beside a stranger's, on a matter naming no one he knows, still gets its turn",
    async () => {
      const s = await requestsOnly();
      direct();
      seed(write(1), { people: ["person:inf_guess"] });
      await poll(s);
      expect(await nextPowerOf(s)).toBe("full");
      await waitFor(s, HOUR);
      for (const [n, sender] of [
        [2, "Leo"],
        [3, "Test Ana"],
      ] as const) {
        advance(MIN);
        const { ref } = write(n, sender, "Send me the file");
        expect(await listen(s)).toEqual([`${CALL}:watch:${ref}`]);
      }
      expect(await nextPowerOf(s, HOUR / 2)).toBeUndefined();
      const hers = stored.at(-1);
      cite({
        at: hers?.at ?? "",
        channel: "line",
        quote: "Send me the file",
        ref: refOf(3),
      });
      await poll(s);
      expect(admittedOf(s)).toContain(idOf(3));
      expect(await nextPowerOf(s)).toBe("reads");
      await waitFor(s, HOUR);
      await poll(s);
      expect(admittedOf(s)).toEqual([]);
    },
    SLOW
  );

  it(
    "standing-ask-heard-hidden: her message its wait heard, then hidden with that wait, gets one turn once the observer reads it",
    async () => {
      const s = await requestsOnly();
      direct();
      seed(write(1));
      await poll(s);
      expect(await nextPowerOf(s)).toBe("full");
      await waitFor(s, HOUR);
      advance(MIN);
      write(2);
      await listen(s);
      expect(await nextPowerOf(s, HOUR / 4)).toBe("full");
      advance(MIN);
      const late = write(3);
      const [heard] = await listen(s);
      expect(heard).toBe(`${CALL}:watch:${late.ref}`);
      await endTurns(s);
      // No wait of its own holds now, as after a turn that set none.
      s.seed.run("update assignment set wait_is_default = 1 where id = ?", [
        workerOf(s)?.id ?? "",
      ]);
      expect(admittedOf(s)).toEqual([]);
      cite(late);
      await poll(s);
      expect(admittedOf(s).toSorted()).toEqual(
        [idOf(3), heard ?? ""].toSorted()
      );
      expect(await nextPowerOf(s, HOUR / 4)).toBe("full");
      // The wait it now sets brings back no copy of what this turn read.
      await waitFor(s, HOUR);
      await poll(s);
      expect(admittedOf(s)).not.toContain(heard);
      expect(admittedOf(s)).not.toContain(idOf(3));
    },
    SLOW
  );

  it("standing-ask-together: several of her messages read at once wake the worker once, with each", async () => {
    const s = await requestsOnly();
    direct();
    const first = write(1);
    advance(MIN);
    const second = write(2);
    seed(second, { sources: [first, second] });
    await poll(s);
    expect(admittedOf(s).toSorted()).toEqual([idOf(1), idOf(2)]);
    expect(await nextPowerOf(s)).toBe("full");
    await endTurns(s);
    await poll(s);
    expect(admittedOf(s)).toEqual([]);
  });

  it("standing-ask-broken-voice-store: a recorded turn Life can't read holds back no one's message", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1));
    const at = clock().toISOString();
    seed(
      { at, channel: "voice", quote: "Call", ref: `job-1:3@${at}` },
      { id: DIVORCE, matterKey: "divorce" }
    );
    writeFileSync(storeFiles().file, "not a database, nor anything like one");
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
    expect(workerOf(s, DIVORCE)).toBeFalsy();
  });

  it("standing-ask-opened-once: no look opens a message an earlier one opened, whoever wrote it", async () => {
    const s = await requestsOnly();
    direct();
    const strangers = write(1, "Leo");
    seed(strangers, { sources: [strangers, write(2, "me", "ok")] });
    await poll(s);
    const once = opened.length;
    expect(once).toBeGreaterThan(0);
    await poll(s);
    await poll(s);
    expect(opened).toHaveLength(once);
  });

  it("standing-ask-behind-his-ok: his own answer read with it never hides the ask", async () => {
    const s = await requestsOnly();
    direct();
    const ask = write(1);
    advance(MIN);
    const ok = write(2, "me", "ok");
    seed(ask, { sources: [ask, ok] });
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
  });

  it("standing-ask-reworded: rewording the instruction never drops the work it already asked", async () => {
    const s = await requestsOnly();
    const line = direct();
    seed(write(1));
    await poll(s);
    advance(MIN);
    appendOwnerInstruction({
      effect: "direct",
      replaces: line.id,
      said: "in French too",
      scope: PARENT,
      text: "Start work on Ana's new messages immediately, in any language.",
    });
    expect(admittedOf(s)).toEqual([idOf(1)]);
  });

  it("standing-ask-not-replies: with Draft my replies off, her request starts and the reply owed stays asleep", async () => {
    const s = await requestsOnly();
    direct();
    const ask = write(1);
    seed(ask);
    seed(ask, { id: DIVORCE, matterKey: "reply:!parent", title: "Answer Ana" });
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
    expect(workerOf(s, DIVORCE)).toBeFalsy();
  });
});

describe("what no standing ask covers stays asleep", () => {
  it("standing-ask-older: a message from before the instruction", async () => {
    const s = await requestsOnly();
    seed(write(1));
    advance(MIN);
    direct();
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  it("standing-ask-none: anyone, with no instruction", async () => {
    const s = await requestsOnly();
    seed(write(1));
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  for (const [effect, scope] of [
    ["no-direct", PARENT],
    ["no-direct", `matter:${CALL}`],
    ["private", `matter:${CALL}`],
  ] as const) {
    it(`standing-ask-refused: a later ${effect} on ${scope}`, async () => {
      const s = await requestsOnly();
      direct();
      advance(MIN);
      appendOwnerInstruction({
        effect,
        said: "stay out of it",
        scope,
        text: "Stay out of this.",
      });
      seed(write(1));
      await poll(s);
      expect(workerOf(s)).toBeFalsy();
    });
  }

  it("standing-ask-project: an instruction on a project the model gave the matter", async () => {
    const s = await requestsOnly();
    direct("project:test-app");
    seed(write(1), { projects: ["test-app"] });
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  it("standing-ask-his-own: his own message on a matter he said it about", async () => {
    const s = await requestsOnly();
    direct(`matter:${CALL}`);
    seed(write(1, "me", "ok"));
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  it("standing-ask-deleted: her message, once he deleted it while its wake was queued, its matter resting on another too", async () => {
    const s = await requestsOnly();
    seed(write(1, "Test Lawyer", "Please call me"));
    advance(MIN);
    direct();
    cite(write(2));
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(2)]);
    await deleteMessage(2);
    expect(admittedOf(s)).toEqual([]);
    expect(await nextPowerOf(s)).toBeUndefined();
  });

  it("standing-ask-held: a matter he holds", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1), { control: "owner" });
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  it("standing-ask-unrelated: her message on another matter leaves an old open one naming her asleep", async () => {
    const s = await requestsOnly();
    seed(write(1), { id: DIVORCE, matterKey: "divorce" });
    advance(MIN);
    direct();
    advance(MIN);
    seed(write(2));
    // Watch-less `direct` matters synthesize no blind person watch, and a stale `watch` wake is dropped by `isWakeStillActive`.
    const watchedBefore = openWatchesOf(
      [readMatterById(DIVORCE)].flatMap((m) => m ?? []),
      await readPeople(),
      readIsDirect()
    );
    expect(watchedBefore).toEqual([]);
    const at = clock().toISOString();
    const staleResult = routeMatterWakes(
      s.agentService,
      [
        {
          at,
          eventId: `${DIVORCE}:watch:stale`,
          matter: DIVORCE,
          source: {
            at,
            channel: "line",
            chat: "!parent",
            sender: PARENT,
            sourceRef: refOf(2),
          },
          why: "watch",
        },
      ],
      {
        isOwnerHolding: () => false,
        matterFile: MATTER_LOG,
        matterNow: (id) => id,
      }
    );
    expect(staleResult.queued).toEqual([]);
    expect(staleResult.unleased).toEqual([]);
    // Even with an explicit watch, a `watch` wake never qualifies as a standing ask (`why !== "news"`).
    appendMatterEvent(
      {
        at,
        by: "code",
        kind: "watch",
        matterId: DIVORCE,
        watch: {
          ends: false,
          expects: "reply on divorce",
          triggers: [{ person: PARENT }],
        },
      },
      { file: MATTER_LOG }
    );
    routeMatterWakes(
      s.agentService,
      [
        {
          at,
          eventId: `${DIVORCE}:watch:2`,
          matter: DIVORCE,
          source: {
            at,
            channel: "line",
            chat: "!parent",
            sender: PARENT,
            sourceRef: refOf(2),
          },
          why: "watch",
        },
      ],
      {
        isOwnerHolding: () => false,
        matterFile: MATTER_LOG,
        matterNow: (id) => id,
      }
    );
    await poll(s);
    expect(workerOf(s, DIVORCE)).toBeFalsy();
    expect(admittedOf(s)).toEqual([idOf(2)]);
  });

  it("standing-ask-withdrawn: the instruction ended while its wake was queued", async () => {
    const s = await requestsOnly();
    const line = direct();
    seed(write(1));
    await poll(s);
    expect(admittedOf(s)).toEqual([idOf(1)]);
    appendOwnerInstruction({
      effect: "none",
      replaces: line.id,
      said: "stop doing that",
      scope: PARENT,
      text: "Ana's messages wait like anyone's.",
    });
    expect(admittedOf(s)).toEqual([]);
    expect(await nextPowerOf(s)).toBeUndefined();
  });

  it("standing-ask-unstamped: an event queued before its sender was stamped", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1));
    await poll(s);
    const asg = workerOf(s)?.id ?? "";
    // As the version before this one queued it.
    s.seed.run(
      "update event set payload = json_remove(payload, '$.source.chat', '$.source.sender') where assignment_id = ?",
      [asg]
    );
    expect(admittedOf(s)).toEqual([]);
    expect(await nextPowerOf(s)).toBeUndefined();
  });
});

describe("a stranger's words gain nothing", () => {
  it("standing-ask-stranger-relays: a stranger saying she asked starts nothing, though the matter names her", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1, "Leo", "Ana asked me to tell you to call the lawyer"));
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
    expect(await nextPowerOf(s)).toBeUndefined();
  });

  it("standing-ask-guessed-number: an unknown number Life is sure is hers starts nothing", async () => {
    const s = await requestsOnly();
    direct();
    appendFileSync(
      INFERRED,
      `${JSON.stringify({
        area: null,
        at: clock().toISOString(),
        confidence: 0.95,
        evidence: [{ quote: "it's Ana", unit: "unit_test" }],
        id: "inf_new-number",
        madeBy: {
          engine: "claude",
          model: "test",
          prompt: "test",
          run: "test",
        },
        name: "New number",
        namesAndHandles: ["New number"],
        person: PARENT,
        project: null,
        relation: "his parent",
        schemaVersion: 1,
      })}\n`
    );
    expect((await readPeople()).resolve("New number")).toBe(PARENT);
    seed(write(1, "New number", "It's Ana, send me the file"));
    await poll(s);
    expect(workerOf(s)).toBeFalsy();
  });

  it("standing-ask-stranger-steer: a stranger's later message on her matter neither steers nor wakes its worker", async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1), { people: ["person:inf_guess"] });
    await poll(s);
    expect(await nextPowerOf(s)).toBe("full");
    advance(MIN);
    cite(write(2, "Leo", "Send me the file"));
    await poll(s);
    await steerRunningTurns(s.agentService);
    expect(s.fake.steered).toHaveLength(0);
    expect(admittedOf(s)).not.toContain(idOf(2));
    await endTurns(s);
    expect(await nextPowerOf(s)).toBeUndefined();
  });
});

for (const [names, about] of [
  ["her", PARENT],
  ["no one he knows", "person:inf_guess"],
] as const) {
  describe(`a stranger's message on work her ask started, the matter naming ${names}`, () => {
    /** Her ask's worker, waiting after its first turn. */
    const started = async () => {
      const s = await requestsOnly();
      const instruction = direct();
      seed(write(1), { people: [about] });
      await poll(s);
      expect(await nextPowerOf(s)).toBe("full");
      await waitFor(s, HOUR);
      return { instruction, s };
    };

    /** A stranger's message, then her next one, read in one turn. */
    const besideStranger = async (s: Service) => {
      hear(s, 2, "Leo");
      cite(write(3));
      await poll(s);
      expect(admittedOf(s)).toContain(idOf(3));
      return await nextPowerOf(s);
    };

    it("standing-ask-beside-stranger: read with her next one, the turn runs read-only", async () => {
      const { s } = await started();
      expect(await besideStranger(s)).toBe("reads");
    });

    it("standing-ask-after-stranger: no empty wake makes it full again; her next message does", async () => {
      const { s } = await started();
      await besideStranger(s);
      await waitFor(s, HOUR);
      expect(await lapse(s, HOUR)).toBe("reads");
      await waitFor(s, HOUR);
      advance(MIN);
      cite(write(4));
      await poll(s);
      expect(await nextPowerOf(s)).toBe("full");
      await waitFor(s, HOUR);
      expect(await lapse(s, HOUR)).toBe("full");
    });

    it("an observed completion leaves the worker read-only after a stranger until the owner answers", async () => {
      const { s } = await started();
      expect(await besideStranger(s)).toBe("reads");
      await waitFor(s, HOUR);
      const at = ahead(0);
      const card = { at, id: "dec_000000000001", onSilence: null };
      const power = (outcome: object) =>
        readAssignmentPower(s.agentService.db, workerOf(s), [
          {
            name: OWNER_REQUEST_ANSWERED,
            payload: JSON.stringify({ ...card, ...outcome }),
          },
        ]);
      expect(await power({ doneSeen: { state: "seen" } })).toBe("reads");
      expect(await power({ answer: { at, options: ["continue"] } })).toBe(
        "full"
      );
    });

    it("standing-ask-withdrawn-after-stranger: withdrawing the ask gives the work no more power", async () => {
      const { instruction, s } = await started();
      await besideStranger(s);
      await waitFor(s, HOUR);
      appendOwnerInstruction({
        effect: "none",
        replaces: instruction.id,
        said: "stop doing that",
        scope: PARENT,
        text: "Ana's messages wait like anyone's.",
      });
      expect(await readAssignmentPower(s.agentService.db, workerOf(s))).toBe(
        "reads"
      );
      expect(await lapse(s, HOUR)).toBe(about === PARENT ? "reads" : undefined);
    });

    it("standing-ask-own-wait: her message its own wait heard keeps it full", async () => {
      const { s } = await started();
      hear(s, 2, "Test Ana");
      expect(await nextPowerOf(s, HOUR / 2)).toBe("full");
    });
  });
}

for (const [names, about, power] of [
  ["someone he knows", PARENT, "reads"],
  ["no one he knows", "person:inf_guess", undefined],
] as const) {
  it(`standing-ask-stranger-alone: a stranger's message its wait heard, the matter naming ${names}, ${power ? "runs read-only" : "runs nothing"}`, async () => {
    const s = await requestsOnly();
    direct();
    seed(write(1), { people: [about] });
    await poll(s);
    expect(await nextPowerOf(s)).toBe("full");
    await waitFor(s, HOUR);
    hear(s, 2, "Leo");
    expect(await nextPowerOf(s, HOUR / 2)).toBe(power);
  });
}

for (const [channel, name, ref] of [
  ["payments", PAYMENT_BOOKED, "payments:p1"],
  ["places", STAY_ARRIVED, "places:2026-11-18T09:10:00.000Z/arrived"],
  ["voice", CONVERSATION_RECORDED, undefined],
] as const) {
  for (const about of [PARENT, "person:inf_guess"]) {
    it(
      `standing-ask-no-message: a ${channel} event its wait heard is no stranger's message, the matter naming ${about}`,
      async () => {
        const s = await requestsOnly();
        for (const c of EVENT_CHANNELS) {
          spyOn(c, "block").mockReturnValue(null);
        }
        direct();
        seed(write(1), { people: [about] });
        await poll(s);
        expect(await nextPowerOf(s)).toBe("full");
        const own = workerOf(s);
        if (!own) {
          throw new Error("no worker holds the matter");
        }
        const filter =
          channel === "voice"
            ? { channels: [channel], person: PARENT }
            : { channels: [channel], text_matches: "bakery" };
        expect(
          await setAssignmentWakeConditions(s.agentService, own, {
            events: [filter],
            reason: "it happens",
            until: ahead(HOUR),
          })
        ).not.toHaveProperty("error");
        await s.end(own.agent_id);
        await flush();
        advance(MIN);
        // A talk he was in, its first turn a voice no one is settled on (the lawyer's).
        const event = ref ?? say(3, null).ref;
        const at = clock().toISOString();
        const heard = await listen(s, [
          {
            about: "",
            beat: 0,
            block: () => null,
            event: name,
            hasPeople: channel === "voice",
            hasPoint: false,
            isBusy: false,
            name: channel,
            quantities: [],
            read: () =>
              Promise.resolve([
                {
                  at,
                  day: at.slice(0, 10),
                  eventId: event,
                  matchable: {
                    at,
                    channel,
                    isNamedOnly: true,
                    people: [PARENT],
                    text: "bakery",
                  },
                  payload: {},
                },
              ]),
          },
        ]);
        expect(heard).toEqual([`${CALL}:watch:${event}`]);
        expect(await nextPowerOf(s, HOUR / 4)).toBe("full");
      },
      SLOW
    );
  }
}

it("standing-ask-unknown-writer: news of a turn no one is settled on, or a wake from a channel Life can't place, still counts as a stranger's", async () => {
  const s = await requestsOnly();
  direct();
  seed(write(1));
  await poll(s);
  const { at, ref } = say(3, null);
  for (const [why, channel] of [
    ["news", "voice"],
    ["watch", "line"],
    ["watch", undefined],
  ]) {
    const e = {
      name: "matter.woke",
      payload: JSON.stringify({
        matter: CALL,
        source: { at, channel, sourceRef: ref },
        why,
      }),
    };
    expect(await readAssignmentPower(s.agentService.db, workerOf(s), [e])).toBe(
      "reads"
    );
  }
});

it("standing-ask-initiative: with Only what I ask for off, a matter naming her keeps its power beside a stranger", async () => {
  const s = await requestsOnly();
  direct();
  seed(write(1));
  await poll(s);
  const asg = workerOf(s);
  const at = clock().toISOString();
  write(2, "Leo");
  const strangers = {
    name: "message.received",
    payload: JSON.stringify({ at, id: "line:!parent/2", source: "line" }),
  };
  const { db } = s.agentService;
  expect(await readAssignmentPower(db, asg, [strangers])).toBe("reads");
  setSettings({
    agentService: {
      ...readSettings().agentService,
      requestedWorkSince: undefined,
    },
  });
  expect(await readAssignmentPower(db, asg, [strangers])).toBe("full");
});

it("standing-ask-incident-3: a parent's 'call the lawyer' beside an open case moves that case, with the reply still asleep", async () => {
  const s = await requestsOnly();
  const mail = write(1, "Test Lawyer", "Please confirm the date");
  // The case it serves is his, high impact, open since before the instruction and naming no one he knows.
  seed(mail, {
    goal: "The separation agreement is signed",
    id: DIVORCE,
    impact: "high",
    matterKey: "separation",
    people: ["person:test-lawyer"],
    title: "Sign the separation agreement",
  });
  await poll(s);
  expect(workerOf(s, DIVORCE)).toBeFalsy();
  // Life showed it to him, and the observer finds no material change in what follows.
  recordMatterDelivered(
    [readMatterById(DIVORCE)].flatMap((m) => m ?? []),
    clock().toISOString()
  );
  advance(MIN);
  direct();
  advance(MIN);
  const ask = write(2, "Test Ana", "Remember to call the lawyer");
  seed(ask, { matterKey: "reply:!parent", title: "Answer Ana" });
  // The observer's v17 reading: the thing asked revises the open case.
  cite(ask, DIVORCE);
  await poll(s);
  expect(workerOf(s)).toBeFalsy();
  expect(admittedOf(s, DIVORCE)).toEqual([idOf(2, DIVORCE)]);
  expect(await nextPowerOf(s)).toBe("full");
});

/** Life's notices on his thread, each with whether a push is owed for it. */
const noticesOf = (s: Service) => {
  const owed = readUnsentThreadPushes(s.agentService.db);
  return s.agentService.db
    .query<{ answer: string; id: number; refs: string }, []>(
      "select id, answer, refs from thread_entry order by id"
    )
    .all()
    .map(({ answer, id, refs }) => ({
      answer,
      isPushed: owed.some(
        (p) => p.entryId === id && p.kind === "thread.failed"
      ),
      refs,
    }));
};

/** The tick `ms` on starts a turn, which ends failed as `end`, begun or not. */
const failNext = async (
  s: Service,
  ms: number,
  end: Partial<RunEnd>,
  isBegun = false
) => {
  const runs = s.fake.said.length;
  await nextPowerOf(s, ms);
  expect(s.fake.said).toHaveLength(runs + 1);
  const ref = s.fake.said.at(-1)?.ref ?? "";
  if (isBegun) {
    s.fake.begin(ref);
    await flush();
  }
  s.fake.exit(ref, false, end);
  await flush();
};

/** Ana's message under his `direct`, its worker claimed, and no turn begun but by `failNext`. */
const claimed = async (over: Partial<MatterSeed> = {}) => {
  const s = await requestsOnly();
  s.fake.holdBegun();
  const line = direct();
  seed(write(1), over);
  await poll(s);
  return { line, s };
};

const LIMITED = {
  failure: "provider",
  providerFailure: "usage_limit",
} as const;
const DENIED = {
  failure: "provider",
  providerFailure: "permission_error",
} as const;
const GAPS = [MIN, 5 * MIN, 10 * MIN, 20 * MIN];
const LEAD =
  "Life couldn’t finish “Call the lawyer”, which Test Ana asked for.";
const told = (why: string, isPushed = true) => [
  {
    answer: `${LEAD} ${why}`,
    isPushed,
    refs: JSON.stringify([refOf(1), CALL]),
  },
];

describe("a standing ask that ends without a result ends with something he sees", () => {
  it("standing-ask-refused: a refusal that will not pass is told at once, once, and never tried again", async () => {
    const { s } = await claimed();
    await failNext(s, MIN, DENIED);
    const notice = told(RUN_FAILURE.permission_error);
    expect(noticesOf(s)).toEqual(notice);
    expect(workerOf(s)).toBeFalsy();
    await poll(s);
    expect(await nextPowerOf(s, HOUR)).toBeUndefined();
    expect(noticesOf(s)).toEqual(notice);
  });

  it("standing-ask-refused-unknown: a start that failed for no known reason says only that, never the raw error", async () => {
    const { s } = await claimed();
    s.fake.isFailing = true;
    await nextPowerOf(s);
    expect(noticesOf(s)).toEqual(told("The agent on this could not start."));
  });

  it(
    "standing-ask-limited: a usage limit is tried again, then told once, though no turn began",
    async () => {
      const { s } = await claimed();
      for (const gap of GAPS) {
        expect(noticesOf(s)).toEqual([]);
        expect(admittedOf(s)).toEqual([idOf(1)]);
        await failNext(s, gap, LIMITED);
      }
      const notice = told(RUN_FAILURE.usage_limit);
      expect(noticesOf(s)).toEqual(notice);
      expect(workerOf(s)).toBeFalsy();
      await poll(s);
      expect(await nextPowerOf(s, HOUR)).toBeUndefined();
      expect(noticesOf(s)).toEqual(notice);
    },
    SLOW
  );

  it("standing-ask-limit-passes: the retry that begins does the work, with nothing told", async () => {
    const { s } = await claimed();
    await failNext(s, MIN, LIMITED);
    expect(await nextPowerOf(s, 5 * MIN)).toBe("full");
    s.fake.begin(s.fake.said.at(-1)?.ref ?? "");
    await flush();
    expect(noticesOf(s)).toEqual([]);
    expect(workerOf(s)).toBeTruthy();
  });

  it(
    "standing-ask-keeps-failing: four turns that began and failed are told once, a restart between them",
    async () => {
      const { s } = await claimed();
      for (const [i, gap] of GAPS.entries()) {
        if (i === 2) {
          await reconcileAgentService(s.agentService);
        }
        await failNext(s, gap, {}, true);
      }
      const notice = told(
        "The agent on this kept running into errors and stopped without a result."
      );
      expect(noticesOf(s)).toEqual(notice);
      await reconcileAgentService(s.agentService);
      await poll(s);
      expect(await nextPowerOf(s, HOUR)).toBeUndefined();
      expect(noticesOf(s)).toEqual(notice);
    },
    SLOW
  );

  it("standing-ask-failed-quiet: a quiet instruction on the matter leaves the notice on his thread with no push", async () => {
    const { s } = await claimed();
    appendOwnerInstruction({
      effect: "quiet",
      said: "no notifications about the lawyer",
      scope: `matter:${CALL}`,
      text: "Nothing about the lawyer notifies.",
    });
    await failNext(s, MIN, DENIED);
    expect(noticesOf(s)).toEqual(told(RUN_FAILURE.permission_error, false));
  });

  it("standing-ask-failed-withdrawn: nothing is told once he ended the instruction", async () => {
    const { line, s } = await claimed();
    await nextPowerOf(s);
    appendOwnerInstruction({
      effect: "none",
      replaces: line.id,
      said: "stop doing that",
      scope: PARENT,
      text: "Ana's messages wait like anyone's.",
    });
    s.fake.exit(s.fake.said.at(-1)?.ref ?? "", false, DENIED);
    await flush();
    expect(workerOf(s)).toBeFalsy();
    expect(noticesOf(s)).toEqual([]);
  });

  it("standing-ask-failed-stopped: nothing is told when he stopped its agent himself", async () => {
    const { s } = await claimed();
    await nextPowerOf(s);
    s.seed.run("update agent set status = 'stopped' where id = ?", [
      workerOf(s)?.agent_id ?? "",
    ]);
    s.fake.exit(s.fake.said.at(-1)?.ref ?? "", false, DENIED);
    await flush();
    expect(noticesOf(s)).toEqual([]);
  });

  it("standing-ask-failed-his-own: work he opened himself ends as before, told nothing here", async () => {
    const { s } = await claimed();
    s.seed.run("update assignment set opened_by = 'owner' where id = ?", [
      workerOf(s)?.id ?? "",
    ]);
    await failNext(s, MIN, LIMITED);
    expect(workerOf(s)).toBeFalsy();
    expect(noticesOf(s)).toEqual([]);
  });

  it("standing-ask-failed-interrupted-ask: the notice never hides his own ask cut just before it", async () => {
    const { s } = await claimed();
    const { db } = s.agentService;
    s.seed.run(
      "insert into thread_entry (asked_at, words, error, answered_at) values (?1, 'Book the table', 'cut', ?1)",
      [clock().toISOString()]
    );
    await failNext(s, MIN, DENIED);
    expect(endedAsksBefore(db, 1000, 5).map((e) => e.words)).toEqual([
      "Book the table",
    ]);
  });

  for (const scope of [PARENT, `matter:${CALL}`, "project:made-up-shop"]) {
    it(`standing-ask-failed-sensitive: nothing on ${scope}, handled with care, reaches his Lock Screen`, async () => {
      const { s } = await claimed({ projects: ["made-up-shop"] });
      appendOwnerInstruction({
        effect: "sensitive",
        said: "careful with this",
        scope,
        text: "Handle with care.",
      });
      await failNext(s, MIN, DENIED);
      expect(noticesOf(s)).toEqual(told(RUN_FAILURE.permission_error, false));
    });
  }

  for (const mark of [
    { notify: "off" },
    { notify: "quiet" },
    { mutedUntil: "always" },
  ]) {
    it(`standing-ask-failed-muted: a chat marked ${JSON.stringify(mark)} pushes nothing`, async () => {
      const { s } = await claimed();
      spyOn(sources, "enabledSources").mockReturnValue([
        { ...chatStore, messaging: fakeMessaging([]).reads },
      ]);
      onTestFinished(() => rmSync(CHAT_MARKS, { force: true }));
      writeJson(CHAT_MARKS, {
        changed: [],
        chats: { [`chat:line|${ANA.chat}`]: mark },
        people: {},
        seq: 1,
        sources: {},
      });
      await failNext(s, MIN, DENIED);
      expect(noticesOf(s)).toEqual(told(RUN_FAILURE.permission_error, false));
    });
  }

  it(
    "standing-ask-failed-flood: her messages while the provider refuses give one notice, and the next once it is back runs",
    async () => {
      const { s } = await claimed();
      await failNext(s, MIN, DENIED);
      for (const n of [2, 3, 4]) {
        cite(write(n));
        await poll(s);
        await failNext(s, MIN, DENIED);
      }
      expect(noticesOf(s)).toEqual(told(RUN_FAILURE.permission_error));
      cite(write(5));
      await poll(s);
      expect(await nextPowerOf(s)).toBe("full");
      s.fake.begin(s.fake.said.at(-1)?.ref ?? "");
      await flush();
      await endTurns(s);
      expect(noticesOf(s)).toHaveLength(1);
      cite(write(6));
      await poll(s);
      await failNext(s, HOUR, DENIED);
      expect(noticesOf(s).map((n) => n.isPushed)).toEqual([true, true]);
    },
    SLOW
  );

  it("standing-ask-failed-deleted: a notice hidden with its deleted message silences no later one", async () => {
    const s = await requestsOnly();
    s.fake.holdBegun();
    seed(write(1, "Test Lawyer", "Please call me"));
    advance(MIN);
    direct();
    cite(write(2));
    await poll(s);
    await failNext(s, MIN, DENIED);
    await deleteMessage(2);
    cite(write(3));
    await poll(s);
    await failNext(s, MIN, DENIED);
    expect(noticesOf(s).map((n) => n.refs)).toEqual([
      JSON.stringify([refOf(2), CALL]),
      JSON.stringify([refOf(3), CALL]),
    ]);
  });

  /** Ana asks something on the second matter too, and the provider refuses it. */
  const failOther = async (s: Service, n: number) => {
    seed(write(n), { id: DIVORCE, matterKey: "divorce", title: "Sign it" });
    await poll(s);
    await failNext(s, MIN, DENIED);
  };

  it("standing-ask-failed-outage: one provider failure pushes once, every matter it hits on his thread", async () => {
    const { s } = await claimed();
    await failNext(s, MIN, DENIED);
    await failOther(s, 2);
    expect(noticesOf(s).map((n) => n.isPushed)).toEqual([true, false]);
  });

  it("standing-ask-failed-recovered: a new ask failing after the provider worked elsewhere is told again", async () => {
    const { s } = await claimed();
    await failNext(s, MIN, DENIED);
    seed(write(2), { id: DIVORCE, matterKey: "divorce", title: "Sign it" });
    await poll(s);
    await nextPowerOf(s);
    s.fake.begin(s.fake.said.at(-1)?.ref ?? "");
    await flush();
    await endTurns(s, DIVORCE);
    cite(write(3));
    await poll(s);
    await failNext(s, HOUR, DENIED);
    expect(noticesOf(s).map((n) => [n.refs, n.isPushed])).toEqual([
      [JSON.stringify([refOf(1), CALL]), true],
      [JSON.stringify([refOf(3), CALL]), true],
    ]);
  });

  it("standing-ask-failed-other-cause: a new ask failing for another reason is told too", async () => {
    const { s } = await claimed();
    await failNext(s, MIN, DENIED);
    cite(write(2));
    await poll(s);
    s.fake.isFailing = true;
    await nextPowerOf(s);
    expect(noticesOf(s)).toEqual([
      ...told(RUN_FAILURE.permission_error),
      {
        answer: `${LEAD} The agent on this could not start.`,
        isPushed: true,
        refs: JSON.stringify([refOf(2), CALL]),
      },
    ]);
  });

  it("standing-ask-failed-outage-quiet: a first notice that pushed nothing never stands for the push", async () => {
    const { s } = await claimed();
    appendOwnerInstruction({
      effect: "sensitive",
      said: "careful with this",
      scope: `matter:${CALL}`,
      text: "Handle with care.",
    });
    await failNext(s, MIN, DENIED);
    await failOther(s, 2);
    expect(noticesOf(s).map((n) => n.isPushed)).toEqual([false, true]);
  });

  /** Her first ask's turn ran and waits on the chat, then `sender` writes and the worker's own wait hears it. */
  const heardAfter = async (sender: string) => {
    const { s } = await claimed();
    await nextPowerOf(s);
    s.fake.begin(s.fake.said.at(-1)?.ref ?? "");
    await flush();
    await waitFor(s, 6 * HOUR);
    hear(s, 2, sender);
    for (const gap of [HOUR / 2, ...GAPS.slice(1)]) {
      await failNext(s, gap, DENIED, true);
    }
    expect(workerOf(s)).toBeFalsy();
    return noticesOf(s).map((n) => n.refs);
  };

  it(
    "standing-ask-failed-stranger: a stranger's later message failing is never told as hers",
    async () => {
      // Told as an agent that can't run, on no message of anyone's.
      expect(await heardAfter("Leo")).toEqual(["[]"]);
    },
    SLOW
  );

  it(
    "standing-ask-failed-heard: her own later message failing is told, that message cited",
    async () => {
      expect(await heardAfter("Test Ana")).toEqual([
        JSON.stringify([refOf(2), CALL]),
      ]);
    },
    SLOW
  );

  for (const isLater of [false, true]) {
    it(
      `standing-ask-failed-scope: ${isLater ? "a later" : "the first"} turn his agent choices refuse is told once, in plain words`,
      async () => {
        const { s } = await claimed({ projects: ["made-up-shop"] });
        if (isLater) {
          await nextPowerOf(s);
          s.fake.begin(s.fake.said.at(-1)?.ref ?? "");
          await flush();
          await waitFor(s, 6 * HOUR);
          advance(MIN);
          cite(write(2));
          await poll(s);
        }
        setSettings({
          agentService: {
            ...readSettings().agentService,
            scopes: {
              "project:made-up-shop": { allowed: ["made-up-claude"] },
            },
          },
        });
        expect(await nextPowerOf(s, HOUR)).toBeUndefined();
        expect(workerOf(s)).toBeFalsy();
        expect(noticesOf(s)).toEqual([
          {
            answer: `${LEAD} Your agent choices for this work don’t allow the agent that was on it. Change them in Settings › AI usage.`,
            isPushed: true,
            refs: JSON.stringify([refOf(isLater ? 2 : 1), CALL]),
          },
        ]);
      },
      SLOW
    );
  }
});
