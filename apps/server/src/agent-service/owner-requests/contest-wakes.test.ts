import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import * as agentServiceRead from "../../agent-service-reads/agent-service-read";
import type { AgentServiceRead } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, MIN } from "../../core/clock";
import {
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  OWNER_REQUEST_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { readRegisteredAgents } from "../../host/agents/registered-agents";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import { CONTEST_WAIT } from "../../memory/owner-requests/draft-contest";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { nextWakeOf } from "../contracts/wake-rule";
import {
  advance,
  ahead,
  asgOf,
  on,
  pastFirstRequest,
  setup,
} from "../test-support/test-agent-service";
import { pollAnswers } from "./answer-poll";
import { readContestedRequest, submitAgentRequest } from "./owner-request-asks";

// The agent service's side of a draft's contest, made up: two agents each draft into Noa's group chat.

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => {
  setSystemTime();
});

const readChat = () =>
  Promise.resolve({
    channel: "whatsapp",
    chat: "120363@g.us",
    text: "See you at seven",
    to: "Climbing group",
  });
const card = (agent: string, over = {}) => ({
  agent,
  ask: "Decide it",
  context: "A made-up reason to ask.",
  deadline: ahead(DAY),
  draft: {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  },
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "skip", label: "Skip" },
  ],
  question: "Send this to the group?",
  push: "none" as const,
  recommended: "send",
  title: "Reply to the group",
  ...over,
});
const ask = (agent: string, over = {}) =>
  submitOwnerRequest("agent_service", card(agent, over), undefined, readChat);
const eventsOf = (
  agentService: ReturnType<typeof setup>["agentService"],
  agent: string
) =>
  agentService.db
    .query<{ event_id: string; name: string; payload: string }, [string]>(
      "select event_id, name, payload from event where assignment_id = ? order by rowid"
    )
    .all(asgOf(agentService, agent));

test("a waiting request wakes its holder once, at once, with facts only; the holder reads it at its agent tool server, and its keep wakes the asker", async () => {
  const { agentService, waiting } = setup();
  const holder = await waiting(DAY);
  const asker = await waiting(DAY);
  await pollAnswers(agentService);
  const held = await ask(holder);
  const w = await ask(asker);
  await pollAnswers(agentService);
  await pollAnswers(agentService);
  const [contested] = eventsOf(agentService, holder);
  expect(eventsOf(agentService, holder)).toHaveLength(1);
  expect(contested?.name).toBe(DRAFT_CONTESTED);
  expect(JSON.parse(contested?.payload ?? "")).toEqual({
    asker,
    channel: "whatsapp",
    chat: "120363@g.us",
    held: held.id,
    id: w.id,
    until: ahead(CONTEST_WAIT),
  });
  if (!contested) {
    throw new Error("missing contested event");
  }
  expect(
    nextWakeOf(
      on(agentService, holder),
      [],
      [{ ...contested, received_at: ahead(0) }]
    )
  ).toMatchObject({
    cause: "answer",
  });
  // The holder reads it, as data; a request in no contest with its own is refused.
  expect(
    readContestedRequest(agentService, on(agentService, holder), w.id)
  ).toMatchObject({
    asker,
    draft: { text: "See you at seven", to: "Climbing group" },
    kept: null,
  });
  const other = await submitOwnerRequest(
    "agent_service",
    card(asker, {
      draft: undefined,
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    })
  );
  expect(() =>
    readContestedRequest(agentService, on(agentService, holder), other.id)
  ).toThrow("is not in a contest with a request from assignment");
  // A keep is the holder's alone, through its own agent tool server.
  await expect(
    submitAgentRequest(agentService, on(agentService, asker), {
      keep: w.id,
      why: "mine",
    })
  ).rejects.toThrow("is not waiting on a request from assignment");
  advance(MIN);
  await submitAgentRequest(agentService, on(agentService, holder), {
    keep: w.id,
    why: "mine answers first",
  });
  await pollAnswers(agentService);
  expect(
    eventsOf(agentService, asker).map((e): [string, unknown] => [
      e.name,
      z.unknown().parse(JSON.parse(e.payload)),
    ])
  ).toEqual([[DRAFT_KEPT, { held: held.id, id: w.id }]]);
  expect(
    readContestedRequest(agentService, on(agentService, asker), w.id).kept
  ).toBe("mine answers first");
});

const waitingRequestIds = async (
  db: ReturnType<typeof setup>["agentService"]["db"],
  asker: string
): Promise<string[] | undefined> => {
  const read = spyOn(
    agentServiceRead,
    "readAgentServiceStore"
  ).mockImplementation(<T>(r: (d: typeof db) => T): AgentServiceRead<T> => ({
    state: "ok",
    value: r(db),
  }));
  const { agents } = await readRegisteredAgents();
  read.mockRestore();
  return agents
    .find((a) => a.id === asker)
    ?.wakesOn.flatMap((l) =>
      "requestForOwner" in l ? [l.requestForOwner] : []
    );
};

test("a merged request's answer wakes both agents", async () => {
  const resolved = spyOn(draftAsk, "resolveDraft").mockImplementation(readChat);
  const { agentService, waiting } = setup();
  const holder = await waiting(DAY);
  const asker = await waiting(DAY);
  await pastFirstRequest(agentService, on(agentService, holder));
  await pollAnswers(agentService);
  const held = on(agentService, holder);
  await submitAgentRequest(agentService, held, card(holder));
  const w = await ask(asker);
  advance(MIN);
  const merged = await submitAgentRequest(
    agentService,
    on(agentService, holder),
    {
      ...card(holder),
      merges: w.id,
    }
  );
  advance(MIN);
  // The merged card's agent waits on the combined card, and on a card of its own asked since, each shown once.
  const later = await ask(asker, {
    draft: undefined,
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
  });
  expect(await waitingRequestIds(agentService.db, asker)).toEqual([
    merged.id,
    later.id,
  ]);
  await answerSubmittedRequest(merged.id, ["skip"]);
  advance(MIN);
  await pollAnswers(agentService);
  const answered = `${merged.id}.answered`;
  expect(eventsOf(agentService, holder).map((e) => e.event_id)).toContain(
    answered
  );
  expect(
    eventsOf(agentService, asker)
      .filter((e) => e.name === OWNER_REQUEST_ANSWERED)
      .map((e) => e.event_id)
  ).toEqual([answered]);
  resolved.mockRestore();
});

// A paired agent asks as itself, with no registered agent.
const PAIRED = "planner";
const askPaired = (over = {}) => {
  const { agent: _, ...paired } = card("");
  return submitOwnerRequest(
    PAIRED,
    { ...paired, ...over },
    undefined,
    readChat
  );
};
/** The answers a paired agent's poll from `from` hears, with their words. */
const pairedHears = (from: Date) =>
  pollOwnerRequests(
    OWNER_REQUEST_ANSWERED,
    ownerRequestCursorOf(from),
    PAIRED
  ).events.map((e) => [
    e.eventId,
    e.data.question,
    e.data.onSilence,
    e.data.answer?.options,
  ]);
const AnsweredPayload = z.object({
  answer: z.object({ options: z.array(z.string()).optional() }).optional(),
  onSilence: z.string().nullable().optional(),
  question: z.string().optional(),
});

const answersOf = (
  agentService: ReturnType<typeof setup>["agentService"],
  agent: string
) =>
  eventsOf(agentService, agent)
    .filter((e) => e.name === OWNER_REQUEST_ANSWERED)
    .map((e) => {
      const p = AnsweredPayload.parse(JSON.parse(e.payload));
      return [e.event_id, p.question, p.onSilence, p.answer?.options];
    });

test("a paired holder's merge: his answer wakes the registered agent whose card it merged, once, and the holder hears it", async () => {
  const { agentService, waiting } = setup();
  const asker = await waiting(DAY);
  await pollAnswers(agentService);
  const from = clock();
  await askPaired();
  const w = await ask(asker);
  advance(MIN);
  const merged = await askPaired({ merges: w.id, onSilence: "skip" });
  advance(MIN);
  await answerSubmittedRequest(merged.id, ["skip"]);
  advance(MIN);
  await pollAnswers(agentService);
  await pollAnswers(agentService);
  const answered = `${merged.id}.answered`;
  expect(answersOf(agentService, asker)).toEqual([
    [answered, undefined, null, ["skip"]],
  ]);
  expect(pairedHears(from)).toEqual([
    [answered, "Send this to the group?", "skip", ["skip"]],
  ]);
});

test("an agent service holder's merge: the paired agent whose card it merged hears his answer, without the holder's words", async () => {
  const resolved = spyOn(draftAsk, "resolveDraft").mockImplementation(readChat);
  const { agentService, waiting } = setup();
  const holder = await waiting(DAY);
  const plan = await pastFirstRequest(agentService, on(agentService, holder));
  await pollAnswers(agentService);
  const from = clock();
  const held = on(agentService, holder);
  await submitAgentRequest(agentService, held, card(holder));
  const w = await askPaired();
  advance(MIN);
  const merged = await submitAgentRequest(
    agentService,
    on(agentService, holder),
    {
      ...card(holder),
      merges: w.id,
      onSilence: "skip",
    }
  );
  advance(MIN);
  await answerSubmittedRequest(merged.id, ["skip"]);
  advance(MIN);
  await pollAnswers(agentService);
  const answered = `${merged.id}.answered`;
  expect(pairedHears(from)).toEqual([[answered, undefined, null, ["skip"]]]);
  // The plan's own answer is the holder's too, queued before this test's cards.
  expect(
    answersOf(agentService, holder).filter((a) => a[0] !== `${plan}.answered`)
  ).toEqual([[answered, "Send this to the group?", "skip", ["skip"]]]);
  resolved.mockRestore();
});
