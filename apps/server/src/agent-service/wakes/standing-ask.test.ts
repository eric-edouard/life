import {
  afterEach,
  describe,
  expect,
  test as it,
  mock,
  onTestFinished,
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
import type { MatterWake } from "../../host/matters/matter-waits";
import { openWatchesOf } from "../../host/matters/matter-waits";
import { appendOwnerInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { indexFileOf } from "../../memory/matters/matter-index";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { openStore, storeFiles } from "../../sources/voice-server/voice-store";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { tick } from "../agent-service-cycle";
import { readAssignmentPower } from "../assignments/assignment-power";
import {
  advance,
  ahead,
  flush,
  setup,
} from "../test-support/test-agent-service";
import { readPeopleOnce } from "./agent-service-polls";
import { pollMatterWakes, routeMatterWakes } from "./arrival-route";
import { steerRunningTurns } from "./steer-running-turns";

// His `direct` on a person ("Start work on new messages immediately") is a request for each new message of theirs
// (`isStandingAskOf`, the owner's incidents of 22 Dec 2026): under requests-only one of them starts a worker, and nobody
// else's does. Made-up people; the messages and turns are opened from their stores, as live.

const sources = await import("../../memory/units/sources");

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
    chat: "!parent",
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
  store.db.run(
    `insert into turns (job_id, turn_index, conversation_id, start_at, end_at, person_id, person_name, is_owner, speaker_basis)
     values ('job-1', ?, 'c1', ?, ?, ?, 'Test Ana', 0, ?)`,
    [n, at, at, person, basis]
  );
  store.db.close();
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

/** Life under requests-only, Draft my replies off unless `agentReplies`, its worker free. */
async function requestsOnly(o: { agentReplies?: boolean } = {}) {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  stored.length = 0;
  const line = {
    ...sources.sourceOf("line"),
    messageAt: (id: string) => {
      const e = stored.find((x) => x.id === id);
      return e && { first: e.at, last: e.at };
    },
    read: () => stored,
  } as unknown as Descriptor;
  spyOn(sources, "enabledSources").mockReturnValue([line] as never);
  const s = setup();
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
      matterId: id,
      refs: [source],
    },
    { evidence: new Map([[source.ref, { text: source.quote }]]) }
  );
};

/** One look for fresh observer news on the matters given, as the agent service's tick takes it. */
const poll = async (s: Service, ...ids: string[]) => {
  await pollMatterWakes(s.agentService, readPeopleOnce(), {
    matterFile: MATTER_LOG,
    storedMatters: (ids.length > 0 ? ids : [CALL]).flatMap((id) => {
      const m = readMatterById(id);
      return m ? [{ ...m, delivered: undefined }] : [];
    }),
    units: [],
    wakes: [],
  });
};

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
const endTurns = async (s: Service) => {
  const agent = workerOf(s)?.agent_id ?? "";
  for (let i = 0; i < 2; i++) {
    await s.end(agent);
    await flush();
  }
};

/** The power of the turn the next tick starts; none when it starts none. */
const nextPowerOf = async (s: Service) => {
  const runs = s.fake.said.length;
  advance(MIN);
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
    await poll(s, CALL, DIVORCE);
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
    // Her `direct` makes each of her matters listen to her (`openWatchesOf`): that wake is no observer news.
    const watched = openWatchesOf(
      [readMatterById(DIVORCE)].flatMap((m) => m ?? []),
      await readPeople(),
      readIsDirect()
    );
    expect(watched[0]?.triggers).toContainEqual({
      from_me: false,
      person: PARENT,
    });
    const at = clock().toISOString();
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
    await poll(s, DIVORCE, CALL);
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
    const [woken] = queuedEvents(s.agentService.db, asg);
    const { source, ...wake }: MatterWake = JSON.parse(woken?.payload ?? "{}");
    // As the version before this one queued it.
    s.seed.run("update event set payload = ? where assignment_id = ?", [
      JSON.stringify({
        ...wake,
        source: { ...source, chat: undefined, sender: undefined },
      }),
      asg,
    ]);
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

it("standing-ask-beside-stranger: a turn handed a stranger's event beside her ask runs read-only; her ask alone runs full", async () => {
  const s = await requestsOnly();
  direct();
  seed(write(1), { people: ["person:inf_guess"] });
  await poll(s);
  const asg = workerOf(s);
  const { db } = s.agentService;
  const [ask] = asg ? requestedWakeOf(db, asg).events : [];
  write(2, "Leo", "Send me the file");
  const { source, ...wake }: MatterWake = JSON.parse(ask?.payload ?? "{}");
  const strangers = {
    name: ask?.name ?? "",
    payload: JSON.stringify({
      ...wake,
      source: {
        ...source,
        chat: undefined,
        sender: undefined,
        sourceRef: refOf(2),
      },
    }),
  };
  const events = ask ? [ask] : [];
  expect(await readAssignmentPower(db, asg, events)).toBe("full");
  expect(await readAssignmentPower(db, asg, [...events, strangers])).toBe(
    "reads"
  );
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
  await poll(s, DIVORCE);
  expect(workerOf(s, DIVORCE)).toBeFalsy();
  advance(MIN);
  direct();
  advance(MIN);
  const ask = write(2, "Test Ana", "Remember to call the lawyer");
  seed(ask, { matterKey: "reply:!parent", title: "Answer Ana" });
  // The observer's v17 reading: the thing asked revises the open case.
  cite(ask, DIVORCE);
  await poll(s, CALL, DIVORCE);
  expect(workerOf(s)).toBeFalsy();
  expect(admittedOf(s, DIVORCE)).toEqual([idOf(2, DIVORCE)]);
  expect(await nextPowerOf(s)).toBe("full");
});
