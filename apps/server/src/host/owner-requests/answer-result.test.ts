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

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { isMac } from "../../core/platform";
import { notSent, mayHaveGone } from "../../core/refused";
import { setSettings } from "../../core/settings";
import { readCorrections } from "../../memory/corrections/corrections";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionVersionOf } from "../../memory/needs-owner/submitted-request-summary";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import {
  notSentOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { voiceConfirmationRefOf } from "../../memory/people/voice-guesses";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { matterNowFixture } from "../../test-data/test-matters";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import { answerWithResult } from "./answer-result";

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
      ...(agent !== undefined && agent !== "" ? { agent } : {}),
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
    assignment !== undefined && assignment !== ""
      ? { claim: (...args) => args[4]({ assignment }) }
      : undefined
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
const asOpenRequest = (
  c: Partial<OpenRequestForOwner>
): OpenRequestForOwner => ({
  about: [],
  asker: "life",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: null,
  deadline: null,
  draft: null,
  goal: null,
  group: "agent question",
  isWaitingOnOwner: true,
  kind: "agent question",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [],
  pushId: "",
  question: "",
  ref: "",
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "",
  ...c,
});
/** The open requests as it is: the open requests, plus made-up guesses. */
let guesses: OpenRequestForOwner[] = [];
let listed: { mockRestore: () => void };
const spySend = async () =>
  spyOn(await import("../../memory/owner-requests/draft-send"), "sendDraft");
let sends: Awaited<ReturnType<typeof spySend>>;
beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  guesses = [];
  listed = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "readSingleOpenRequestForOwner"
  ).mockImplementation(async (ref) => {
    const found = agentQuestionsNow().find(
      (d) => d.state === "open" && d.id === ref
    );
    if (found) {
      return asOpenRequest({
        cardVersion: await versionNow(found.id),
        deadline: found.deadline,
        group: "agent question",
        ref: found.id,
      });
    }
    return guesses.find((g) => g.ref === ref);
  });
  sends = await spySend();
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
      ...(answerKey !== undefined && answerKey !== "" ? { answerKey } : {}),
      report: (s) => {
        steps.push(s);
      },
    }
  );
  return { result, steps };
};

const stepNowOf = (
  step: Partial<MatterStepNow> & { ref: string }
): MatterStepNow => ({
  at: "2026-11-01T09:00:00.000Z",
  day: "2026-11-01",
  kind: "to_do",
  quote: "it",
  text: "it",
  ...step,
});

const matterViewOf = (m: {
  goal?: { at: string; by: "life"; text: string };
  id: string;
  lifecycle?: MatterView["lifecycle"];
  steps: (Partial<MatterStepNow> & { ref: string })[];
}): MatterView => {
  const steps = m.steps.map(stepNowOf);
  return {
    areas: [],
    ...(m.goal ? { goal: m.goal } : {}),
    hasOwnOpenStep: false,
    id: m.id,
    important: false,
    lifecycle: m.lifecycle ?? "open",
    name: m.id,
    openSteps: steps,
    owedTo: [],
    projects: [],
    status: "moving",
    steps,
    waitingOn: [],
    with: [],
  };
};

/** `readMatterBook` and `readMatterBookAndRecords` mocked, the book as `matters`; gives their restore. */
const withBook = async (matters: Parameters<typeof matterViewOf>[0][]) => {
  const views = matters.map(matterViewOf);
  const mattersMod = await import("../../memory/matters/matters");
  const book = spyOn(mattersMod, "readMatterBookAndRecords");
  const list = spyOn(mattersMod, "readMatterBook");
  book.mockResolvedValue({
    book: views,
    ownerSteps: [],
    records: {
      episodeOf: new Map(),
      episodes: [],
      isMailer: () => false,
      ledger: [],
      observations: [],
      refOf: (r: string) => r,
      retired: new Map(),
      stamp: undefined,
      todoItems: [],
    },
  });
  list.mockImplementation((p, t) =>
    mattersMod.readMatterBookAndRecords(p, t).then((r) => r.book)
  );
  return () => {
    list.mockRestore();
    book.mockRestore();
  };
};

it("a send: the plan first, the steps in order, the lines written, the send and the asker", async () => {
  sends.mockImplementation((_d, _t, o) => {
    o.onStep?.("chat_checked");
    o.onStep?.("handed");
    o.onStep?.("confirmed", { eventId: "$ev1" });
    return Promise.resolve(["$ev1"]);
  });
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
  expect(r.asker).toMatchObject({ told: "not_yet" });
});

it("Google sign-in follows the refused mail account through an answer and a reread, never through an uncertain send", async () => {
  const from = "sender@example.com";
  const mail = {
    channel: "gmail",
    from,
    subject: "Meeting",
    text: "Friday works.",
    to: "reader@example.com",
  };
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "A reply",
      deadline: new Date(Date.now() + DAY).toISOString(),
      draft: { ...mail, styleDigest: "none" },
      onSilence: "wait",
      options: OPTIONS,
      question: "Send the reply?",
      title: "Reply",
    },
    undefined,
    () => Promise.resolve(mail)
  );
  sends.mockRejectedValueOnce(
    notSent("Google refused access", { reason: "google_sign_in" })
  );
  const result = await call(id, ["send"], "tap-missing").result;
  expect(result.send).toMatchObject({
    canRetry: true,
    googleAddress: from,
    state: "not_sent",
  });
  const stored = readAll().get(id);
  expect(stored?.draft?.text).toBe(mail.text);
  expect(stored && notSentOf(stored)).toMatchObject({
    canRetry: true,
    googleAddress: from,
  });
  expect(sends).toHaveBeenCalledTimes(1);
  sends.mockRejectedValueOnce(mayHaveGone("Check Sent in Gmail"));
  const uncertain = await call(id, ["send"], "tap-retry").result;
  expect(uncertain.send).toMatchObject({
    canRetry: false,
    state: "may_have_gone",
  });
  expect(uncertain.send).not.toHaveProperty("googleAddress");
  expect(
    notSentOf(readAll().get(id) ?? { deadline: "" }, stored?.notSent)
  ).not.toHaveProperty("googleAddress");
  expect(sends).toHaveBeenCalledTimes(2);
});

it.each(["messages", "mail"])(
  "Automation denial for %s survives a reread, never a later ambiguous send",
  async (target) => {
    const message =
      target === "messages"
        ? { channel: "imessage", text: "Friday works.", to: "+15550100" }
        : {
            channel: "mail",
            from: "sender@example.com",
            subject: "Meeting",
            text: "Friday works.",
            to: "reader@example.com",
          };
    const { id } = await submitOwnerRequest(
      "planner",
      {
        context: "A reply",
        deadline: new Date(clock().getTime() + DAY).toISOString(),
        draft: { ...message, styleDigest: "none" },
        onSilence: "wait",
        options: OPTIONS,
        question: "Send the reply?",
        title: "Reply",
      },
      undefined,
      () => Promise.resolve({ ...message, chat: message.to })
    );
    const reason = `${target}_automation`;
    sends.mockRejectedValueOnce(notSent("Blocked", { reason }));
    const denied = await call(id, ["send"], "tap-missing").result;
    const stored = readAll().get(id);
    if (!stored?.notSent) throw new Error("Missing failed send");
    expect(stored.draft?.text).toBe(message.text);
    expect(stored.notSent.automationTarget).toBe(target);
    expect(denied.send).toMatchObject({ canRetry: true, state: "not_sent" });
    for (const shown of [denied.send, notSentOf(stored)]) {
      const offered =
        typeof shown === "object" &&
        shown !== null &&
        "automationTarget" in shown
          ? shown.automationTarget
          : undefined;
      expect(offered).toBe(isMac ? target : undefined);
    }
    expect(
      notSentOf({ ...stored, deadline: stored.notSent.at })
    ).not.toHaveProperty("automationTarget");
    expect(
      notSentOf({ ...stored, notSent: undefined }, stored.notSent)
    ).not.toHaveProperty("automationTarget");
    expect(sends).toHaveBeenCalledTimes(1);
    sends.mockRejectedValueOnce(mayHaveGone("Unknown", { reason }));
    const uncertain = await call(id, ["send"], "tap-again").result;
    expect(uncertain.send).toMatchObject({
      canRetry: false,
      state: "may_have_gone",
    });
    expect(uncertain.send).not.toHaveProperty("automationTarget");
    expect(sends).toHaveBeenCalledTimes(2);
  }
);

it("a late not-sent, after the card's deadline, cannot be retried", async () => {
  const { id } = await card();
  const d = agentQuestionsNow().find((x) => x.id === id);
  if (!d) {
    throw new Error("missing card");
  }
  expect(
    notSentOf(
      { ...d, deadline: "2020-01-01T00:00:00.000Z" },
      {
        at: "2026-01-01T00:00:00.000Z",
        error: "not sent: x",
        id,
        kind: "send-failed",
        schemaVersion: OWNER_REQUESTS_VERSION,
      }
    )?.canRetry
  ).toBe(false);
});

// PR 600's verdict: two "it is this person" answers at once naming different people: the second got the first's result.
it("two calls at once naming different people, or a new person by another name: the second is refused", async () => {
  guesses = [asOpenRequest({ about: ["Sam"], group: "name", ref: "name:sam" })];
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
  ).mockReturnValue({
    eventId: "mev_000000000001",
    isWritten: true,
    now: matterNowFixture({ id: "matter_000000000001" }),
  });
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
    asOpenRequest({
      group: "ending",
      matter: { id: "matter_000000000001", name: "Boiler" },
      ref: "matter_000000000001",
    }),
    asOpenRequest({
      about: ["Kit", "+33600000001"],
      group: "guessed person",
      ref: "person:inf_kit",
    }),
    asOpenRequest({ group: "voice", ref: voiceRef }),
  ];
  const queue = spyOn(
    await import("../../voice-server/voice-server-speakers"),
    "readNamingQueueNow"
  ).mockResolvedValue([item]);
  const send = spyOn(
    await import("../../voice-server/voice-server-speakers"),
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

const HAND_OVER = [
  { icon: "agent" as const, id: "start", label: "Hand over", takes: null },
];

it("a your move: Hand over asks the agent service with his words, reports its stages in one plan and returns the agent service's result", async () => {
  const steps = ["obs_000000000071", "unit_000000000072"];
  const handOver = asOpenRequest({
    goal: "The boiler is serviced",
    group: "your move",
    matter: { id: "matter_000000000007", name: "Boiler service" },
    options: HAND_OVER,
    ref: "move:matter_000000000007/obs_000000000071",
  });
  guesses = [handOver];
  const restoreBook = await withBook([
    {
      goal: {
        at: "2026-11-17T02:00:00Z",
        by: "life",
        text: "The boiler is serviced",
      },
      id: "matter_000000000007",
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
      c?.report({ step: stage, ...detail });
    }
    // The agent service anchors its agent on the matter: the card leaves.
    guesses = [];
    return Promise.resolve(started);
  });
  try {
    const { result, steps: reported } = call(handOver.ref, ["start"], "tap-s", {
      note: "Serviced and the leak fixed",
    });
    const r = await result;
    expectWire("answer_request_for_owner_handed_over", r, true);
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
      step: "matter_000000000007",
    });
    expect(r).toMatchObject({
      kind: "your move",
      start: { state: "started" },
    });
    expect(readCorrections()).toEqual([]);
    // The same tap again after a dropped stream: its result, no second ask of the agent service.
    expect(
      await call(handOver.ref, ["start"], "tap-s", {
        note: "Serviced and the leak fixed",
      }).result
    ).toBe(r);
    expect(agentService).toHaveBeenCalledTimes(1);
  } finally {
    agentService.mockRestore();
    restoreBook();
  }
});

const StartStage = z.enum([
  "agent_service_accepted",
  "session_open",
  "turn_begun",
]);
const StartedResult = z.object({
  action: z.literal("start"),
  agent: z.string().nullable(),
  ask: z.string(),
  assignment: z.string().nullable(),
  failed: z
    .object({
      reason: z.string(),
      stage: StartStage,
    })
    .nullable(),
  model: z.string().nullable(),
  nothingRunning: z.boolean(),
  runtime: z.string().nullable(),
  stages: z.array(
    z.discriminatedUnion("stage", [
      z.object({
        agent: z.string(),
        at: z.string(),
        stage: z.literal("agent_service_accepted"),
      }),
      z.object({
        at: z.string(),
        link: z.string(),
        session: z.string(),
        stage: z.literal("session_open"),
      }),
      z.object({
        at: z.string(),
        stage: z.literal("turn_begun"),
      }),
    ])
  ),
  state: z.enum(["started", "not_started"]),
});

/** The agent service's answer to a start, as the phone's fixture has it: one that began, else `not_started`. */
function readStarted(name = "started") {
  return StartedResult.parse(
    JSON.parse(
      readFileSync(
        join(
          import.meta.dir,
          `../../../../../fixtures/wire/life/change_registered_agent_${name}.json`
        ),
        "utf8"
      )
    )
  );
}

it("registered-agent-goal-kept: a Hand over the agent service did not start: the result says where it stopped, the card stays, and his next tap starts again", async () => {
  const handOver = asOpenRequest({
    goal: "The photo is framed",
    group: "your move",
    matter: { id: "matter_000000000008", name: "Frame the photo" },
    options: HAND_OVER,
    ref: "move:matter_000000000008/obs_000000000081",
  });
  guesses = [handOver];
  const restoreBook = await withBook([
    {
      goal: {
        at: "2026-11-17T02:00:00Z",
        by: "life",
        text: "The photo is framed",
      },
      id: "matter_000000000008",
      steps: [{ ref: "obs_000000000081" }],
    },
  ]);
  const agentService = spyOn(
    await import("../agents/change-registered-agent"),
    "changeRegisteredAgent"
  )
    .mockResolvedValueOnce(readStarted("not_started"))
    .mockResolvedValueOnce(readStarted());
  try {
    const first = call(handOver.ref, ["start"], "tap-1");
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
    expect(guesses).toEqual([handOver]);
    // The same tap's retry after a dropped stream gets its failed result: the agent service is not asked again.
    expect(await call(handOver.ref, ["start"], "tap-1").result).toMatchObject({
      start: { state: "not_started" },
    });
    expect(agentService).toHaveBeenCalledTimes(1);
    const again = await call(handOver.ref, ["start"], "tap-2").result;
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
  guesses = [asOpenRequest({ group: "voice", ref: voiceRef })];
  const grown = {
    ...shown,
    voices: [
      ...shown.voices,
      { conversationId: "c3", jobId: "job-3", speakerLabel: "B" },
    ],
  };
  const queue = spyOn(
    await import("../../voice-server/voice-server-speakers"),
    "readNamingQueueNow"
  ).mockResolvedValue([grown]);
  const send = spyOn(
    await import("../../voice-server/voice-server-speakers"),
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
  const step = (ref: string, text: string): MatterStepNow => ({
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
    asOpenRequest({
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
