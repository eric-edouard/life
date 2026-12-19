import { Database } from "bun:sqlite";
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test as it,
  spyOn,
} from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { mayHaveGone, notSent } from "../../core/refused";
import { setSettings } from "../../core/settings";
import { cursorAt } from "../../memory/asks/draft";
import { readCorrections } from "../../memory/corrections/corrections";
import { notSentOf } from "../../memory/owner-requests/owner-request-after-answer";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionVersionOf } from "../../memory/owner-requests/submitted-request-summary";
import { readSubmittedRequestVersion } from "../../memory/owner-requests/submitted-request-version-reads";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { voiceConfirmationRefOf } from "../../memory/people/voice-guesses";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import type { NamingQueueItem } from "../../sources/voice-server/voice-server-speakers";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { ProgressStep } from "../connector/tool-call";
import { answerWithResult } from "./answer-result";
import { undoAnswer } from "./answer-undo";

// Made-up people, chats and ids throughout.

/** People who know no one, for a voice card's ref. */
const NO_ONE = {
  names: new Map<string, string>(),
  refOf: (r: string) => r,
  resolve: () => null,
};
const draft = { channel: "whatsapp", text: "Can you come Friday?", to: "Kit" };
// Stored as a draft asked before 8 Dec 2026 was: its bridge's tag and account id, never what the result shows.
const readChat = () =>
  Promise.resolve({
    ...draft,
    chat: "155@s.whatsapp.net",
    to: "Kit Moreau (WA) (155@s.whatsapp.net)",
  });
const OPTIONS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];
const card = (asker = "planner", agent?: string, assignment?: string) =>
  submitOwnerRequest(
    asker,
    {
      ...(agent ? { agent } : {}),
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      draft: { ...draft, styleDigest: "none" },
      onSilence: "wait",
      options: OPTIONS,
      question: "Send Kit the message?",
      title: "Ask Kit",
    },
    undefined,
    readChat,
    assignment ? { claim: (...args) => args[4]({ assignment }) } : undefined
  );

/** Card `ref`'s version as his app reads it (a made-up one for a guess, which has no stored card). */
const versionNow = async (ref: string) => {
  const stored = readAll().get(ref);
  return stored ? await readSubmittedRequestVersion(stored) : VERSION;
};
const VERSION = "0000000000000000";
/** The version his tap names: the stored card's, as his app read it. */
const versionKnown = (ref: string) => {
  const stored = readAll().get(ref);
  return stored ? agentQuestionVersionOf(stored) : VERSION;
};
const asInbox = (c: Partial<RequestForOwner>) =>
  ({
    about: [],
    cardVersion: "0000000000000000",
    matter: null,
    pushId: "",
    ...c,
  }) as InboxRequestForOwner;
/** The inbox as it is: the open requests, plus made-up guesses. */
let guesses: InboxRequestForOwner[] = [];
let listed: ReturnType<typeof spyOn>;
let sends: ReturnType<typeof spyOn>;
beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  guesses = [];
  listed = spyOn(
    await import("../../memory/owner-requests/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(async () => [
    ...(await Promise.all(
      agentQuestionsNow()
        .filter((d) => d.state === "open")
        .map(async (d) =>
          asInbox({
            cardVersion: await versionNow(d.id),
            deadline: d.deadline,
            group: "agent question",
            ref: d.id,
          })
        )
    )),
    ...guesses,
  ]);
  sends = spyOn(
    await import("../../memory/owner-requests/draft-send"),
    "sendDraft"
  );
});
afterEach(() => {
  listed.mockRestore();
  sends.mockRestore();
});
afterAll(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

/** Runs a call and keeps every step it reports. */
const call = (
  ref: string,
  options: string[],
  answerKey?: string,
  extra = {}
) => {
  const steps: Record<string, unknown>[] = [];
  const result = answerWithResult(
    ref,
    {
      ...(options.length === 1 && options[0] === "later"
        ? {}
        : { cardVersion: versionKnown(ref) }),
      options,
      ...extra,
    },
    {
      reader: { clientId: "test", kind: "app" as const },
      ...(answerKey ? { answerKey } : {}),
      report: (s) => steps.push(s),
    }
  );
  return { result, steps };
};

/** `readPeople`, `readMatterBook` and `readMatterBookAndRecords` mocked, the book as `matters`; gives their restore. */
const withBook = async (matters: unknown[]) => {
  const people = spyOn(
    await import("../../memory/people/read-people"),
    "readPeople"
  );
  const mattersMod = await import("../../memory/matters/matters");
  const book = spyOn(mattersMod, "readMatterBookAndRecords");
  const list = spyOn(mattersMod, "readMatterBook");
  people.mockResolvedValue({} as never);
  book.mockResolvedValue({ book: matters, ownerSteps: [] } as never);
  list.mockImplementation((p, t) =>
    mattersMod.readMatterBookAndRecords(p, t).then((r) => r.book)
  );
  return () => {
    list.mockRestore();
    book.mockRestore();
    people.mockRestore();
  };
};

it("a send: the plan first, the steps in order, the lines written, the send and the asker, no inbox", async () => {
  sends.mockImplementation(
    (
      _d: unknown,
      _t: unknown,
      o: { onStep?: (s: string, d?: object) => void }
    ) => {
      o.onStep?.("chat_checked");
      o.onStep?.("handed");
      o.onStep?.("confirmed", { eventId: "$ev1" });
      return Promise.resolve(["$ev1"]);
    }
  );
  const { id } = await card();
  const { result, steps } = call(id, ["send"], "tap-1");
  const r = await result;
  expectWire("answer_request_for_owner_sent", r, true);
  expect(steps.map((s) => s.plan ?? s.step)).toEqual([
    ["recorded", "chat_checked", "handed", "confirmed"],
    "recorded",
    "chat_checked",
    "handed",
    "confirmed",
  ]);
  expect(steps[0]).toMatchObject({ limitSeconds: 45 });
  expect(steps.find((s) => s.step === "confirmed")).toMatchObject({
    eventId: "$ev1",
  });
  expect(r).toMatchObject({
    asker: { name: "planner", told: "on_its_next_poll" },
    changed: { options: ["send"], requestForOwner: id, state: "answered" },
    kind: "agent question",
    ref: id,
    send: {
      channel: "whatsapp",
      eventId: "$ev1",
      state: "sent",
      to: "Kit Moreau",
    },
  });
  expect(r).not.toHaveProperty("inbox");
  expect(r.done).toMatchObject([
    { answerKey: "tap-1", kind: "answered" },
    { eventId: "$ev1", kind: "sent" },
  ]);
});

// 19 Nov 2026: the phone showed a failed send that had gone out; the second tap carried a new key and was refused.
it("an answered request asked the same answer again under a new key: its first result, nothing sent, nothing written; another answer is refused", async () => {
  sends.mockResolvedValue(["$ev9"]);
  const { id } = await card();
  const first = await call(id, ["send"], "tap-1").result;
  const lines = readFileSync(OWNER_REQUESTS, "utf8");
  expect(await call(id, ["send"], "tap-2").result).toEqual(first);
  expect(await call(id, ["send"]).result).toEqual(first);
  expect(sends).toHaveBeenCalledTimes(1);
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(lines);
  await expect(call(id, ["wait"], "tap-3").result).rejects.toThrow(
    "no longer open"
  );
  expect(sends).toHaveBeenCalledTimes(1);
});

// A registered agent's agent service that never queues: the answer once waited 5 s for it.
it("an asker whose agent service never queues is not waited for: the result comes at the proof", async () => {
  const { id } = await card("agent_service", "agt_0123456789ab");
  const started = performance.now();
  const { result, steps } = call(id, ["wait"], "tap-w");
  const r = await result;
  expect(performance.now() - started).toBeLessThan(2000);
  expect(steps[0]?.plan).toEqual(["recorded"]);
  expect(steps.map((s) => s.step).filter(Boolean)).toEqual(["recorded"]);
  expect(r).not.toHaveProperty("inbox");
  expect(r.asker).toMatchObject({ told: "not_yet" });
});

it("a not-sent outcome reopens the card: the result says so and whether to try again; the same tap again returns it, a new tap sends once", async () => {
  sends.mockRejectedValueOnce(
    notSent("someone wrote in Kit Moreau since this card was asked")
  );
  const { id } = await card();
  const first = await call(id, ["send"], "tap-1").result;
  expectWire("answer_request_for_owner_not_sent", first, true);
  expect(first).toMatchObject({
    asker: { told: "not_told" },
    changed: { options: ["send"], state: "open" },
    send: {
      canRetry: true,
      reason: expect.stringContaining("someone wrote"),
      state: "not_sent",
    },
  });
  // The tap again (a dropped stream): the stored result, no second send.
  const again = await call(id, ["send"], "tap-1").result;
  expect(again).toMatchObject({ send: { state: "not_sent" } });
  expect(sends).toHaveBeenCalledTimes(1);
  expect(agentQuestionsNow()[0]?.notSent).toBeDefined();
  // His new tap sends, with the attempt's instant as its baseline.
  sends.mockResolvedValueOnce(["$ev2"]);
  const second = await call(id, ["send"], "tap-2").result;
  expect(second).toMatchObject({ send: { eventId: "$ev2", state: "sent" } });
  expect(sends).toHaveBeenCalledTimes(2);
  expect(sends.mock.calls[1]?.[2]).toMatchObject({
    since: new Date(agentQuestionsNow()[0]?.notSent?.at ?? ""),
  });
  // And the same tap again after it sent: the stored sent, nothing more.
  const third = await call(id, ["send"], "tap-2").result;
  expect(third).toMatchObject({ send: { eventId: "$ev2", state: "sent" } });
  expect(sends).toHaveBeenCalledTimes(2);
});

it("an older not-sent tap replayed returns its own stored result and sends nothing; a different key and answer on an open call is refused", async () => {
  sends.mockRejectedValueOnce(notSent("someone wrote"));
  sends.mockRejectedValueOnce(notSent("someone wrote again"));
  const { id } = await card();
  await call(id, ["send"], "tap-a").result;
  await call(id, ["send"], "tap-b").result;
  expect(sends).toHaveBeenCalledTimes(2);
  const replay = await call(id, ["send"], "tap-a").result;
  expect(replay).toMatchObject({
    send: {
      reason: expect.stringContaining("someone wrote"),
      state: "not_sent",
    },
  });
  expect(sends).toHaveBeenCalledTimes(2);
  sends.mockImplementation(
    () => new Promise((r) => setTimeout(() => r(["$e"]), 50))
  );
  const first = call(id, ["send"], "x").result;
  await expect(call(id, ["wait"], "y").result).rejects.toThrow("Not done");
  await first;
  sends.mockReset();
});

it("a late not-sent, after the card's deadline, cannot be retried", async () => {
  const { id } = await card();
  const d = agentQuestionsNow().find(
    (x) => x.id === id
  ) as SubmittedRequestForOwner;
  expect(
    notSentOf({ ...d, deadline: "2020-01-01T00:00:00.000Z" }, {
      at: "2026-01-01T00:00:00.000Z",
      error: "not sent: x",
    } as never)?.canRetry
  ).toBe(false);
});

it("a never-retryable not-sent says canRetry false; may have gone stays answered", async () => {
  sends.mockRejectedValueOnce(notSent("the file is gone", { canRetry: false }));
  const { id } = await card();
  expect((await call(id, ["send"], "a").result).send).toMatchObject({
    canRetry: false,
    state: "not_sent",
  });
  sends.mockRejectedValueOnce(mayHaveGone("no answer"));
  expect((await call(id, ["send"], "b").result).send).toMatchObject({
    canRetry: false,
    state: "may_have_gone",
  });
  // The same answer again is its first result; another answer finds no open check.
  expect((await call(id, ["send"], "c").result).send).toMatchObject({
    state: "may_have_gone",
  });
  await expect(call(id, ["wait"], "c").result).rejects.toThrow(
    "no longer open"
  );
  expect(sends).toHaveBeenCalledTimes(2);
});

it("two calls at once on one check: one answer, both get its result", async () => {
  sends.mockResolvedValue(["$ev3"]);
  const { id } = await card();
  const [a, b] = await Promise.all([
    call(id, ["send"]).result,
    call(id, ["send"]).result,
  ]);
  expect(a).toBe(b);
  expect(sends).toHaveBeenCalledTimes(1);
});

// 19 Nov 2026 (review A, B2): two keyless calls with different answers: the second was handed the first's result as its own.
it("two calls at once with different answers: the second is refused by the card as stored, keyed or not; only the first is written", async () => {
  sends.mockImplementation(
    () => new Promise((r) => setTimeout(() => r(["$e"]), 50))
  );
  const { id } = await card();
  const first = call(id, ["send"]).result;
  // Each runs in its own turn of owner-requests.lock: the second finds the card answered.
  await expect(call(id, ["wait"]).result).rejects.toThrow(
    /no longer open|is answered/
  );
  await expect(call(id, ["wait"], "same").result).rejects.toThrow(
    /no longer open|is answered/
  );
  expect((await first).changed).toMatchObject({ options: ["send"] });
  sends.mockReset();
});

// PR 600's verdict: two "it is this person" answers at once naming different people: the second got the first's result.
it("two calls at once naming different people, or a new person by another name: the second is refused", async () => {
  guesses = [asInbox({ about: ["Sam"], group: "name", ref: "name:sam" })];
  const first = call("name:sam", ["this-is"], undefined, {
    person: "person:gran",
  }).result;
  await expect(
    call("name:sam", ["this-is"], undefined, { person: "person:partner" })
      .result
  ).rejects.toThrow("another answer to");
  await expect(
    call("name:sam", ["this-is"], undefined, { name: "Sam Lee" }).result
  ).rejects.toThrow("another answer to");
  expect(await first).toMatchObject({ changed: { person: "person:gran" } });
  expect(readCorrections()).toMatchObject([{ person: "person:gran" }]);
});

it("a request without a send: its plan has no send steps", async () => {
  const { id } = await card();
  const { result, steps } = call(id, ["wait"]);
  const r = await result;
  expect(steps[0]?.plan).toEqual(["recorded"]);
  expect(r.send).toBeNull();
  expect(sends).not.toHaveBeenCalled();
});

it("a registered agent's asker: not yet without an agent service, queued then woken as the agent service's rows say", async () => {
  const { id } = await card("agent_service", "agt_0123456789ab");
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_test', 'agt_0123456789ab', '2026-11-18T08:00:00.000Z', 'owner', '2026-11-19T08:00:00.000Z')"
  );
  try {
    const r = await call(id, ["wait"]).result;
    expect(r.asker).toMatchObject({
      agent: "agt_0123456789ab",
      told: "not_yet",
      why: "Life has not queued this answer for the agent yet",
    });
    const { id: id2 } = await card("agent_service", "agt_0123456789ab");
    db.run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, ?, ?)",
      [
        "asg_test",
        `${id2}.answered`,
        "requestForOwner.answered",
        "{}",
        "2026-11-18T09:00:00.000Z",
      ]
    );
    expect((await call(id2, ["wait"]).result).asker).toMatchObject({
      told: "queued",
    });
    const { id: id3 } = await card(
      "agent_service",
      "agt_0123456789ab",
      "asg_test"
    );
    db.run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, ?, ?)",
      [
        "asg_test",
        `${id3}.answered`,
        "requestForOwner.answered",
        "{}",
        "2026-11-18T09:00:00.000Z",
      ]
    );
    db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, ?, ?)",
      ["agt_0123456789ab", "asg_test", "answer", "2026-11-18T09:00:05.000Z"]
    );
    expect((await call(id3, ["wait"]).result).asker).toMatchObject({
      told: "woken",
    });
    const { id: id4 } = await card(
      "agent_service",
      "agt_0123456789ab",
      "asg_test"
    );
    db.run("update assignment set agent_id = 'agt_00000000fe11'");
    expect((await call(id3, ["wait"]).result).asker).toMatchObject({
      agent: "agt_0123456789ab",
      told: "woken",
    });
    expect((await call(id4, ["wait"]).result).asker).toMatchObject({
      agent: "agt_00000000fe11",
    });
  } finally {
    db.close();
    setSettings({ agentService: null });
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }
}, 15_000);

it("each kind says what changed: an ending, a person (two parallel calls write once), a voice with its counts", async () => {
  const record = spyOn(
    await import("../../memory/matters/matter-controls"),
    "recordMatterControl"
  ).mockReturnValue({ now: {} } as never);
  const item: NamingQueueItem = {
    clips: [],
    conversations: 2,
    evidence: [],
    id: "v1",
    isLikely: false,
    kind: "new_person",
    likely: [],
    name: null,
    personId: null,
    voices: [
      { conversationId: "c1", jobId: "job-1", speakerLabel: "A" },
      { conversationId: "c1", jobId: "job-1", speakerLabel: "B" },
      { conversationId: "c2", jobId: "job-2", speakerLabel: "A" },
    ],
    words: 9,
  };
  const voiceRef = voiceConfirmationRefOf(NO_ONE, item);
  guesses = [
    asInbox({
      group: "ending",
      matter: { id: "matter_000000000001", name: "Boiler" },
      ref: "matter_000000000001",
    }),
    asInbox({
      about: ["Kit", "+33600000001"],
      group: "guessed person",
      ref: "person:inf_kit",
    }),
    asInbox({ group: "voice", ref: voiceRef }),
  ];
  const queue = spyOn(
    await import("../../sources/voice-server/voice-server-speakers"),
    "readNamingQueueNow"
  ).mockResolvedValue([item]);
  const send = spyOn(
    await import("../../sources/voice-server/voice-server-speakers"),
    "answerNamingQueue"
  ).mockResolvedValue({ personId: "p1" });
  try {
    const ended = await call("matter_000000000001", ["outdated"], "tap-e", {
      note: "paid",
    }).result;
    // The same tap again after a dropped connection: its stored result, not "no longer open".
    expect(
      await call("matter_000000000001", ["outdated"], "tap-e", { note: "paid" })
        .result
    ).toBe(ended);
    expect(ended).toMatchObject({
      asker: { told: "recorded" },
      changed: {
        ending: "done",
        matter: { id: "matter_000000000001" },
        step: "matter_000000000001",
      },
      kind: "ending",
      send: null,
    });
    const [x, y] = await Promise.all([
      call("person:inf_kit", ["this-is"]).result,
      call("person:inf_kit", ["this-is"]).result,
    ]);
    expect(x).toBe(y);
    expect(x).toMatchObject({
      changed: {
        corrections: 1,
        names: ["Kit", "+33600000001"],
        person: "person:inf_kit",
      },
    });
    expect(readCorrections()).toHaveLength(1);
    const { steps, result } = call(voiceRef, ["media"]);
    expect(await result).toMatchObject({
      changed: { answer: "media", conversations: 2, person: "p1", voices: 3 },
    });
    expect(steps.map((s) => s.plan ?? s.step)).toEqual([
      ["recorded"],
      "recorded",
    ]);
    await expect(call("person:none", ["this-is"]).result).rejects.toThrow(
      "no longer open"
    );
  } finally {
    record.mockRestore();
    queue.mockRestore();
    send.mockRestore();
  }
});

it("a new matter: Start asks the agent service with his words, reports its stages in one plan and returns the agent service's result", async () => {
  const steps = ["obs_000000000071", "unit_000000000072"];
  const newMatter = asInbox({
    group: "new matter",
    matter: { id: "matter_000000000007", name: "Boiler service" },
    ref: "matter_000000000007",
  });
  guesses = [newMatter];
  const restoreBook = await withBook([
    {
      goal: {
        at: "2026-11-17T02:00:00Z",
        by: "life",
        text: "The boiler is serviced",
      },
      id: newMatter.ref,
      steps: steps.map((ref) => ({ ref })),
    },
  ]);
  const started = readStarted();
  const agentService = spyOn(
    await import("../agents/change-registered-agent"),
    "changeRegisteredAgent"
  ).mockImplementation((_change, c) => {
    c?.report({
      limitSeconds: 20,
      plan: ["agent_service_accepted", "session_open", "turn_begun"],
    });
    for (const { stage, ...detail } of started.stages) {
      c?.report({ step: stage as ProgressStep, ...detail });
    }
    // The agent service anchors its agent on the matter: the card leaves.
    guesses = [];
    return Promise.resolve(started as never);
  });
  try {
    const { result, steps: reported } = call(
      newMatter.ref,
      ["start"],
      "tap-s",
      {
        note: "Serviced and the leak fixed",
      }
    );
    const r = await result;
    expectWire("answer_request_for_owner_new_matter_started", r, true);
    expect(reported.map((s) => s.plan ?? s.step)).toEqual([
      ["agent_service_accepted", "session_open", "turn_begun", "recorded"],
      "agent_service_accepted",
      "session_open",
      "turn_begun",
      "recorded",
    ]);
    expect(reported[0]).toMatchObject({ limitSeconds: 25 });
    expect(agentService.mock.calls[0]?.[0]).toEqual({
      action: "start",
      said: "Serviced and the leak fixed",
      step: newMatter.ref,
    });
    expect(r).toMatchObject({
      kind: "new matter",
      start: { state: "started" },
    });
    expect(readCorrections()).toEqual([]);
    // The same tap again after a dropped stream: its result, no second ask of the agent service.
    expect(
      await call(newMatter.ref, ["start"], "tap-s", {
        note: "Serviced and the leak fixed",
      }).result
    ).toBe(r);
    expect(agentService).toHaveBeenCalledTimes(1);
  } finally {
    agentService.mockRestore();
    restoreBook();
  }
});

/** The agent service's answer to a start, as the phone's fixture has it: one that began, else `not_started`. */
function readStarted(name = "started") {
  return JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        `../../../../../fixtures/wire/life/change_registered_agent_${name}.json`
      ),
      "utf8"
    )
  ) as { stages: { stage: string }[] };
}

it("registered-agent-goal-kept: a new matter's Start the agent service did not start: the result says where it stopped, the card stays, and his next tap starts again", async () => {
  const newMatter = asInbox({
    group: "new matter",
    matter: { id: "matter_000000000008", name: "Frame the photo" },
    ref: "matter_000000000008",
  });
  guesses = [newMatter];
  const restoreBook = await withBook([
    {
      goal: {
        at: "2026-11-17T02:00:00Z",
        by: "owner",
        text: "The photo is framed",
      },
      id: newMatter.ref,
      steps: [{ ref: "obs_000000000081" }],
    },
  ]);
  const agentService = spyOn(
    await import("../agents/change-registered-agent"),
    "changeRegisteredAgent"
  )
    .mockResolvedValueOnce(readStarted("not_started") as never)
    .mockResolvedValueOnce(readStarted() as never);
  try {
    const first = call(newMatter.ref, ["start"], "tap-1");
    const refused = await first.result;
    expect(first.steps[0]?.plan).toEqual([
      "agent_service_accepted",
      "session_open",
      "turn_begun",
      "recorded",
    ]);
    expect(refused).toMatchObject({
      start: {
        failed: { stage: "agent_service_accepted" },
        state: "not_started",
      },
    });
    expect(guesses).toEqual([newMatter]);
    // The same tap's retry after a dropped stream gets its failed result: the agent service is not asked again.
    expect(await call(newMatter.ref, ["start"], "tap-1").result).toMatchObject({
      start: { state: "not_started" },
    });
    expect(agentService).toHaveBeenCalledTimes(1);
    const again = await call(newMatter.ref, ["start"], "tap-2").result;
    expect(again).toMatchObject({ start: { state: "started" } });
    expect(agentService).toHaveBeenCalledTimes(2);
  } finally {
    agentService.mockRestore();
    restoreBook();
  }
});

// life#765: the tapped voice card is the group he saw. Grown by a recording since: refused, nothing sent. The same
// recordings in another order: the same card, accepted.
it("a voice card's tap: refused with no write once its group grew, accepted when only reordered", async () => {
  const shown: NamingQueueItem = {
    clips: [],
    conversations: 1,
    evidence: [],
    id: "v2",
    isLikely: false,
    kind: "new_person",
    likely: [],
    name: null,
    personId: null,
    voices: [
      { conversationId: "c1", jobId: "job-1", speakerLabel: "A" },
      { conversationId: "c2", jobId: "job-2", speakerLabel: "A" },
    ],
    words: 9,
  };
  const voiceRef = voiceConfirmationRefOf(NO_ONE, shown);
  guesses = [asInbox({ group: "voice", ref: voiceRef })];
  const grown = {
    ...shown,
    voices: [
      ...shown.voices,
      { conversationId: "c3", jobId: "job-3", speakerLabel: "B" },
    ],
  };
  const queue = spyOn(
    await import("../../sources/voice-server/voice-server-speakers"),
    "readNamingQueueNow"
  ).mockResolvedValue([grown]);
  const send = spyOn(
    await import("../../sources/voice-server/voice-server-speakers"),
    "answerNamingQueue"
  ).mockResolvedValue({ personId: "p1" });
  try {
    await expect(call(voiceRef, ["media"], "tap-g").result).rejects.toThrow(
      "no longer open"
    );
    expect(send).not.toHaveBeenCalled();
    queue.mockResolvedValue([{ ...shown, voices: shown.voices.toReversed() }]);
    expect(await call(voiceRef, ["media"], "tap-r").result).toMatchObject({
      changed: { answer: "media" },
    });
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    queue.mockRestore();
    send.mockRestore();
  }
});

// A your move card is titled by its step (his word, 4 Dec 2026, replacing mark-done-closes-matter of 30 Nov): his Mark as
// done or Drop is about that step; the matter's next step of his is asked next.
it("your move: Mark step done ends its step alone; Drop ends another's the same way, recorded as dropped; each fresh Not yet press is its own answer, the same press retried writes once", async () => {
  const step = (ref: string, text: string) => ({
    at: "2026-11-01T09:00:00.000Z",
    day: "2026-11-01",
    kind: "to_do",
    quote: "it",
    ref,
    text,
  });
  const [paint, oil, clear, sell] = [
    step("obs_000000000071", "Paint the gate"),
    step("obs_000000000072", "Oil the gate's hinges"),
    step("obs_000000000073", "Clear the shed"),
    step("obs_000000000074", "Sell the old mower"),
  ];
  const moveCard = (matter: string, name: string, subject: string) =>
    asInbox({
      group: "your move",
      matter: { id: matter, name },
      options: LIFE_OWNER_REQUESTS["your move"].options.filter(
        (o) => o.id !== "start"
      ),
      ref: `move:${matter}/${subject}`,
      subject,
      title: subject,
    });
  const move = moveCard("matter_000000000007", "Garden gate", paint.ref);
  const drop = moveCard("matter_000000000008", "Garden shed", sell.ref);
  guesses = [move, drop];
  const restoreBook = await withBook([
    { id: "matter_000000000007", lifecycle: "open", steps: [paint, oil] },
    { id: "matter_000000000008", lifecycle: "open", steps: [clear, sell] },
  ]);
  try {
    const ny = "step-not-yet";
    await call(move.ref, ["done"], "tap-done").result;
    await call(drop.ref, ["drop"], "tap-drop").result;
    await call(move.ref, ["not-yet"], "tap-1").result;
    await call(move.ref, ["not-yet"], "tap-1").result;
    await call(move.ref, ["not-yet"], "tap-2").result;
    const lines = readCorrections().map((c) =>
      c.kind === "outdated" ? [...c.observations, c.outcome] : c.kind
    );
    const a = [paint.ref, undefined];
    const b = [sell.ref, "dropped"];
    expect(lines).toEqual([a, "move-ended", b, "move-ended", ny, ny]);
  } finally {
    restoreBook();
  }
});

// Plan 2026-12-18-unified-draft, rev 6 Q': his Send waits its turn behind another send into the chat; he undoes it and
// taps Send again, the same words on the same card version. The first send's turn comes and goes nowhere; the second
// is not handed the first's result, and goes once.
it("send-undo-send-while-queued: only the newer answer's send goes, once; a retry of it shares its result", async () => {
  const { id } = await card();
  const now = new Date();
  // His typed 👍 into the same chat, its send held: it holds the chat's one send turn and withdraws no card.
  const like = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: {
          channel: "whatsapp",
          onMessage: "whatsapp:1",
          reaction: "👍",
          to: "Kit",
        },
        name: "Kit",
      },
      now
    ),
    now,
    // A reaction has no files to read.
    ({ files: _files, ...d }) =>
      Promise.resolve({
        ...d,
        chat: "155@s.whatsapp.net",
        to: "Kit Moreau (WA) (155@s.whatsapp.net)",
      }),
    { seenUpTo: cursorAt(now), typed: true }
  );
  const released = Promise.withResolvers<string[]>();
  const handed: string[] = [];
  sends.mockImplementation((d: { reaction?: string; text?: string }) => {
    handed.push(d.reaction ?? d.text ?? "");
    return d.reaction === undefined
      ? Promise.resolve([`$e${handed.length}`])
      : released.promise;
  });
  const ahead = call(like.id, ["send"]).result;
  await until(() => handed.includes("👍"));
  const a = call(id, ["send"], "tap-a");
  await until(() => a.steps.some((s) => s.step === "queued"));
  await undoAnswer(id);
  const b = call(id, ["send"], "tap-b");
  await until(() => b.steps.some((s) => s.step === "queued"));
  // The same tap again while B waits: it shares B's result, nothing more is written or sent.
  const bAgain = call(id, ["send"], "tap-b");
  released.resolve(["$like"]);
  await ahead;
  await expect(a.result).rejects.toThrow("changed since you saw it");
  const [bResult, bAgainResult] = await Promise.all([b.result, bAgain.result]);
  expect(bResult.send).toMatchObject({ state: "sent" });
  expect(bAgainResult).toBe(bResult);
  expect(handed.filter((t) => t === draft.text)).toEqual([draft.text]);
  sends.mockReset();
});

/** Waits a tick at a time until `isDone` (bounded: a test's own timeout ends it). */
const until = async (isDone: () => boolean) => {
  while (!isDone()) {
    await Bun.sleep(1);
  }
};
