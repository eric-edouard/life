import type { Mock } from "bun:test";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { notSent } from "../../core/refused";
import { setSettings, settings } from "../../core/settings";
import type { buildServer } from "../../host/http/mcp";
import { SUBMIT_REQUEST_FOR_OWNER } from "../../host/http/tools/owner-request-tools";
import * as openRequests from "../../host/open-requests/open-requests";
import {
  answerWithResult,
  editDraftWithVersion,
  reviseDraftWithVersion,
} from "../../host/owner-requests/answer-result";
import type { MessageDraft, StoredDraft } from "../../memory/asks/draft";
import { cursorAt } from "../../memory/asks/draft";
import { readCorrections } from "../../memory/corrections/corrections";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import {
  submitOwnerRequest,
  withdrawRequestsForDeletedSources,
} from "../../memory/needs-owner/submit-owner-request";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { STALE_OWNER_REQUEST } from "../../memory/owner-requests/owner-request-version";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestDetails,
} from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { storedCardVersionNow } from "../../test-data/card-version";
import { register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { agentToolCallerOf } from "../registered-agent-tools/agent-tool-caller";
import {
  readsServerOf,
  registeredAgentToolServer,
} from "../registered-agent-tools/agent-tool-mcp";
import { agentToolCapabilitiesOf } from "../registered-agent-tools/registered-agent-tool";
import { sendRefusalOf } from "../runtimes/tool-guard";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  ahead,
  askedOf,
  callAgentToolOf,
  on,
  ownerRequestFields,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { messageOf } from "./main-session-prompt";
import { screenLinesOf } from "./main-session-screen";
import { turnsIn } from "./main-session-turn-state";
import { openEntry } from "./thread-entries";

// Step 4 synthetic regression suite (plan/2026-12-24-conversation-requests.md): Ask Life `thread_posted` filtering,
// existing authority boundaries (no owner-only answer tool, no inferred approval on bare "yes" / tap, ambiguity
// refusal), steering via existing tools, cross-device stale taps, change during approval, repeated taps, offline
// return and read retries. Made-up people and chats; every outgoing send is mocked.

const CHAT = "155@s.whatsapp.net";
const DRAFT: MessageDraft = {
  channel: "whatsapp",
  styleDigest: "none",
  text: "Can you meet at 6?",
  to: "Kit",
};
const OPTS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];

const resolvedChat = ({
  files: _files,
  ...d
}: MessageDraft): Promise<StoredDraft> => {
  const isHandle = d.to.includes("@");
  return Promise.resolve({
    ...d,
    chat: isHandle ? d.to : `${d.to.toLowerCase()}@s.whatsapp.net`,
    to: isHandle ? "Kit Moreau" : `${d.to} Moreau`,
  });
};

const listToolNames = async (
  server: ReturnType<typeof buildServer>
): Promise<string[]> => {
  const res = await createMcpHandler(() => server.mcp, {}).fetch(
    new Request("http://127.0.0.1/mcp", {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const raw = await res.text();
  const line =
    raw
      .split("\n")
      .find((l) => l.startsWith("data: "))
      ?.slice("data: ".length) ?? raw;
  const parsed = z
    .object({
      result: z
        .object({ tools: z.array(z.object({ name: z.string() })).optional() })
        .optional(),
    })
    .parse(JSON.parse(line));
  return (parsed.result?.tools ?? []).map((item) => item.name);
};

const draftSubmission = (
  over: Partial<Parameters<typeof submitOwnerRequest>[1]> = {}
) => ({
  ...ownerRequestFields("send"),
  context: "A made-up dinner plan.",
  deadline: ahead(DAY),
  draft: DRAFT,
  onSilence: "wait",
  options: OPTS,
  question: "Send this to Kit?",
  title: "Dinner with Kit",
  ...over,
});

const submitDraftCard = (
  asker = "planner",
  over: Partial<Parameters<typeof submitOwnerRequest>[1]> = {}
) => submitOwnerRequest(asker, draftSubmission(over), undefined, resolvedChat);

const appCall = (answerKey?: string) => ({
  ...(answerKey === undefined ? {} : { answerKey }),
  reader: { clientId: "device-a", kind: "app" as const },
  report: () => undefined,
});

const mainCardInput = (over: Record<string, unknown> = {}) =>
  SUBMIT_REQUEST_FOR_OWNER.input.parse({
    ask: "Send it",
    context: "Dinner plan.",
    deadline: ahead(DAY),
    draft: DRAFT,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "skip", label: "Skip" },
    ],
    push: "none",
    question: "Send this?",
    recommended: "send",
    said: "Make it shorter",
    title: "Message Kit",
    ...over,
  });

let t: TestAgentService;
let resolvedSpy: Mock<typeof draftAsk.resolveDraft>;
let sendSpy: Mock<typeof draftSend.sendDraft>;
const savedSettings = settings();

beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
    memory: null,
  });
  resolvedSpy = spyOn(draftAsk, "resolveDraft").mockImplementation(
    resolvedChat
  );
  sendSpy = spyOn(draftSend, "sendDraft").mockResolvedValue(["$ev1"]);
});

afterEach(() => {
  resolvedSpy.mockRestore();
  sendSpy.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

afterAll(() => {
  setSettings({
    agentService: savedSettings.agentService ?? null,
    memory: savedSettings.memory ?? null,
  });
});

test("thread_posted omits typed composer cards, hidden sources, deletions, deleted origin entries and send_back cards", async () => {
  seeding(t.agentService.db).run(
    "insert into thread_entry (asked_at, words, answer, reactions) values (?, 'Earlier', 'Ok.', '[]')",
    [clock().toISOString()]
  );
  advance(MIN);

  const typed = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: { channel: "whatsapp", text: "Private typed", to: CHAT },
        name: "Kit",
      },
      clock()
    ),
    clock(),
    resolvedChat,
    { seenUpTo: cursorAt(clock()), typed: true }
  );
  const visible = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Eva" },
  });
  recordDelivered(visible.id, { rules: ["test"], verdict: "deliver" });

  const sentBack = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Finn" },
  });
  recordDelivered(sentBack.id, {
    note: "Not needed",
    rules: ["test"],
    verdict: "send_back",
  });

  const deletedCard = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Gael" },
  });
  recordDelivered(deletedCard.id, { rules: ["test"], verdict: "deliver" });
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: clock().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [deletedCard.id],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

  const deletedOriginCard = await submitDraftCard(OWNER_ASKER, {
    draft: { ...DRAFT, to: "Iris" },
  });
  seeding(t.agentService.db).run(
    "insert into thread_entry (asked_at, words, answer, reactions, refs, deleted_at) values (?, null, null, '[]', ?, ?)",
    [
      clock().toISOString(),
      JSON.stringify([deletedOriginCard.id]),
      clock().toISOString(),
    ]
  );

  const stepDeletedCard = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Juno" },
  });
  recordDelivered(stepDeletedCard.id, { rules: ["test"], verdict: "deliver" });
  await withdrawRequestsForDeletedSources([stepDeletedCard.id], clock());

  const unsafePaymentId = "dec_c3d4e5f6a1b2";
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [
    {
      ask: "Pay invoice",
      asker: "planner",
      at: clock().toISOString(),
      context:
        "Transfer 4,500 THB to 444-5-66666-7 from [message](life:msg:whatsapp|whatsapp:1550002@s.whatsapp.net/missing-msg).",
      deadline: ahead(DAY),
      id: unsafePaymentId,
      kind: "asked",
      links: [],
      needs: [
        { currency: "THB", kind: "amount", value: 4500 },
        {
          bank: "Kasikorn",
          holder: "Coral Supplier",
          kind: "account",
          number: "444-5-66666-7",
        },
      ],
      onSilence: "wait",
      options: [
        { id: "paid", label: "Paid" },
        { id: "skip", label: "Skip" },
      ],
      question: "Pay 444-5-66666-7?",
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Pay 444-5-66666-7",
    },
  ]);
  recordDelivered(unsafePaymentId, { rules: ["test"], verdict: "deliver" });

  advance(MIN);
  seeding(t.agentService.db).run(
    "insert into thread_entry (asked_at, words, answer, reactions) values (?, 'What is open?', '', '[]')",
    [clock().toISOString()]
  );
  const prompt = messageOf(
    t.agentService.db,
    { words: "What is open?" },
    3
  ).text;
  expect(prompt).toContain(visible.id);
  const hiddenIds = [
    typed.id,
    sentBack.id,
    deletedCard.id,
    deletedOriginCard.id,
    stepDeletedCard.id,
    unsafePaymentId,
  ];
  for (const hiddenId of hiddenIds) {
    expect(prompt).not.toContain(hiddenId);
  }
  // The same cards in view on his phone: only the one his thread may show is named, with the turn above it.
  const onScreen = () =>
    screenLinesOf(
      t.agentService.db,
      {
        tab: "thread",
        visible: ["entry:1", "entry:2", "entry:99", visible.id, ...hiddenIds],
      },
      readAll
    ).join("\n");
  expect(onScreen()).toContain(
    JSON.stringify({
      tab: "thread",
      inView: [
        { answer: "Ok.", asked: "Earlier", entry: 1 },
        { card: visible.id, title: "Dinner with Kit" },
      ],
    })
  );
  // A card open alone, gone since his phone named it, is not named either.
  for (const open of hiddenIds) {
    expect(
      screenLinesOf(t.agentService.db, { open, visible: [open] }, readAll)
    ).toEqual([]);
  }
  // Words added to a running turn show the answer that is stored on the turn's first entry.
  const turnId = 77;
  seeding(t.agentService.db).run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id, reactions) values (101, ?1, 'Book it', 'Booked for eight.', ?1, ?2, '[]'), (102, ?1, 'For three', '', ?1, ?2, '[]')",
    [clock().toISOString(), turnId]
  );
  expect(
    screenLinesOf(t.agentService.db, { visible: ["entry:102"] }, readAll).join(
      "\n"
    )
  ).toContain(
    JSON.stringify({
      inView: [{ answer: "Booked for eight.", asked: "For three", entry: 102 }],
    })
  );
  // A wake with the phone in his pocket names nothing.
  expect(screenLinesOf(t.agentService.db, {}, readAll)).toEqual([]);
  expect(prompt).not.toContain("444-5-66666-7");

  // Once closed, an unsafe payment card keeps its ref in `thread_posted` while redacting unverified account numbers from title/question.
  await answerSubmittedRequest(unsafePaymentId, ["paid"], undefined, {
    via: "connector",
  });
  const closedPrompt = messageOf(
    t.agentService.db,
    { words: "What is open?" },
    3
  ).text;
  expect(closedPrompt).toContain(unsafePaymentId);
  expect(closedPrompt).toContain("[payment details removed]");
  expect(closedPrompt).not.toContain("444-5-66666-7");
  expect(onScreen()).toContain(unsafePaymentId);
  expect(onScreen()).toContain("[payment details removed]");
  expect(onScreen()).not.toContain("444-5-66666-7");

  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect(
    messageOf(t.agentService.db, { words: "What is open?" }, 3).text
  ).not.toContain(visible.id);
  expect(onScreen()).not.toContain(visible.id);
  // The thread alone in front says nothing.
  expect(screenLinesOf(t.agentService.db, { tab: "thread" }, readAll)).toEqual(
    []
  );
});

test("main session has no owner-only answer_request_for_owner tool; send guard blocks MCP and CLI; bare 'yes' / tap and ambiguous redraft refuse", async () => {
  const mainId = register(t.agentService, {
    brief: "Main",
    folder: t.dir,
    runtime: "pi",
  });
  seeding(t.agentService.db).run(
    "update agent set role = 'main' where id = ?",
    [mainId]
  );
  const mainAsg = on(t.agentService, mainId);
  const grant = {
    agentId: mainId,
    assignmentId: mainAsg.id,
    key: "trn_test",
    power: "full" as const,
    traceId: "trace_test",
    turnId: 1,
  };
  expect(
    await listToolNames(
      registeredAgentToolServer(t.agentService, mainId, grant)
    )
  ).not.toContain("answer_request_for_owner");
  expect(
    await listToolNames(readsServerOf(t.agentService, mainId, grant))
  ).not.toContain("answer_request_for_owner");

  expect(
    sendRefusalOf(
      {
        tool_input: { options: ["send"], ref: "dec_0123456789ab" },
        tool_name: "mcp__life__answer_request_for_owner",
      },
      { owner: "Test" }
    )
  ).toContain("refused");
  expect(
    sendRefusalOf(
      {
        tool_input: {
          command:
            "bun life memory answer-request-for-owner dec_0123456789ab send --version 0000000000000000",
        },
        tool_name: "Bash",
      },
      { owner: "Test" }
    )
  ).toContain("refused");

  const turn = Number(
    seeding(t.agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'owner', ?)",
      [mainId, mainAsg.id, clock().toISOString()]
    ).lastInsertRowid
  );
  openEntry(t.agentService.db, { key: "tap-yes", words: "Yes" });
  turnsIn(t.agentService.db).set(turn, {
    acts: [],
    entry: 1,
    followUps: new Map(),
    isTap: true,
    say: () => undefined,
    words: [
      {
        ask: "ask:tap-yes",
        isSpoken: false,
        isTap: true,
        screen: "null",
        text: "Yes",
      },
    ],
  });
  const caller = agentToolCallerOf(
    t.agentService,
    agentOf(t.agentService.db, mainId),
    mainAsg,
    openTurn(t.agentService.db, mainId) ?? undefined,
    {
      can: agentToolCapabilitiesOf(agentOf(t.agentService.db, mainId)),
      reader: { clientId: "test", kind: "app" },
      report: () => undefined,
      server: { mode: "connector" },
    }
  );
  await expect(
    SUBMIT_REQUEST_FOR_OWNER.run(
      mainCardInput({ said: "Yes", sendNow: true }),
      caller
    )
  ).rejects.toThrow("tapped");

  turnsIn(t.agentService.db).set(turn, {
    acts: [],
    entry: 1,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [
      {
        ask: "ask:typed",
        isSpoken: false,
        screen: "null",
        text: "Make it shorter",
      },
    ],
  });
  for (const text of ["Draft A", "Draft B"]) {
    await SUBMIT_REQUEST_FOR_OWNER.run(
      mainCardInput({ draft: { ...DRAFT, text } }),
      caller
    );
  }
  await expect(
    SUBMIT_REQUEST_FOR_OWNER.run(
      mainCardInput({
        changed: ["edit:words"],
        draft: { ...DRAFT, text: "Draft C" },
      }),
      caller
    )
  ).rejects.toThrow("revises");
  expect(sendSpy).not.toHaveBeenCalled();
});

test("conversational steering via forward_owner_ask_to_agent and correct_memory stays within existing authority and never sends", async () => {
  const workerId = register(t.agentService, {
    brief: "Dinner planner",
    folder: t.dir,
    runtime: "pi",
  });
  const asg = on(t.agentService, workerId);
  const { id } = await submitAgentRequest(
    t.agentService,
    asg,
    draftSubmission()
  );
  recordDelivered(id, { rules: ["test"], verdict: "deliver" });

  await askedOf(t, "Make it shorter and ask for a high chair", async (ref) => {
    const main = agentInRole(t.agentService.db, "main");
    await callAgentToolOf(t, main?.id ?? "", "forward_owner_ask_to_agent", {
      agent: workerId,
      kind: "redraft",
      said: "Make it shorter and ask for a high chair",
      to: asg.id,
    });
    t.fake.hear(ref, {
      kind: "words",
      text: "Passed your note to the planner.",
    });
  });
  expect(agentQuestionsNow().find((d) => d.id === id)?.state).toBe("open");

  const deferUntil = ahead(HOUR);
  await askedOf(t, "Ask me in an hour about dinner", async (ref) => {
    const main = agentInRole(t.agentService.db, "main");
    await callAgentToolOf(t, main?.id ?? "", "correct_memory", {
      correction: { kind: "deferred", ref: id, until: deferUntil },
      said: "Ask me in an hour about dinner",
    });
    t.fake.hear(ref, { kind: "words", text: "Put off for an hour." });
  });
  expect(readCorrections().at(-1)).toMatchObject({
    kind: "deferred",
    note: "Ask me in an hour about dinner",
    ref: id,
    until: deferUntil,
  });

  const countBefore = readCorrections().length;
  await askedOf(t, "I don't care about dinner", async (ref) => {
    const main = agentInRole(t.agentService.db, "main");
    await callAgentToolOf(t, main?.id ?? "", "correct_memory", {
      correction: { kind: "owner-request-dismissed", ref: id },
      said: "I don't care about dinner",
    });
    t.fake.hear(ref, { kind: "words", text: "Pick an option on the card." });
  });
  expect(readCorrections()).toHaveLength(countBefore);
  expect(sendSpy).not.toHaveBeenCalled();
});

test("cross-device stale taps, change during approval, ambiguous options, repeated taps, offline return and read retries enforce at-most-once sends", async () => {
  const { id } = await submitDraftCard("planner");
  recordDelivered(id, { rules: ["test"], verdict: "deliver" });

  const firstRead = await openRequests.readPendingOwnerRequests(50, {
    his: true,
  });
  if (!("requestsForOwner" in firstRead)) {
    throw new Error("expected full read");
  }
  const v1 = firstRead.requestsForOwner.find((c) => c.ref === id)?.cardVersion;
  expect(v1).toBeDefined();
  expect(
    await openRequests.readPendingOwnerRequests(50, {
      his: true,
      ifNot: firstRead.version,
    })
  ).toEqual({ unchanged: true, version: firstRead.version });

  await expect(
    answerWithResult(
      id,
      { cardVersion: v1, options: ["send", "wait"] },
      appCall()
    )
  ).rejects.toThrow("one pick");
  await expect(
    answerWithResult(id, { cardVersion: v1, options: ["bogus"] }, appCall())
  ).rejects.toThrow("not among");
  expect(sendSpy).not.toHaveBeenCalled();

  const v2 = String(
    (
      await editDraftWithVersion(
        id,
        { bubbles: [{ i: 0, text: "Can you meet at 7?" }] },
        v1
      )
    ).cardVersion
  );
  expect(v2).not.toBe(v1);
  await expect(
    answerWithResult(
      id,
      { cardVersion: v1, options: ["send"] },
      appCall("dev-a")
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  await expect(
    reviseDraftWithVersion(id, "Make it shorter", v1)
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  await expect(
    editDraftWithVersion(id, { bubbles: [{ i: 0, text: "At 8?" }] }, v1)
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(sendSpy).not.toHaveBeenCalled();

  const secondRead = await openRequests.readPendingOwnerRequests(50, {
    his: true,
    ifNot: firstRead.version,
  });
  const secondCards =
    "requestsForOwner" in secondRead ? secondRead.requestsForOwner : [];
  expect(secondCards.find((c) => c.ref === id)?.cardVersion).toBe(v2);

  const readOpenOrig = openRequests.readOpenRequestForOwner;
  const raceSpy = spyOn(
    openRequests,
    "readOpenRequestForOwner"
  ).mockImplementationOnce(async (ref) => {
    const open = await readOpenOrig(ref);
    await editDraftByHand(ref, {
      bubbles: [{ i: 0, text: "Can you meet at 7:30?" }],
    });
    return open;
  });
  await expect(
    answerWithResult(
      id,
      { cardVersion: v2, options: ["send"] },
      appCall("race")
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  raceSpy.mockRestore();
  expect(sendSpy).not.toHaveBeenCalled();

  const v3 = storedCardVersionNow(id);
  sendSpy.mockRejectedValueOnce(notSent("bridge offline"));
  expect(
    await answerWithResult(
      id,
      { cardVersion: v3, options: ["send"] },
      appCall("tap-offline")
    )
  ).toMatchObject({
    changed: { state: "open" },
    send: { canRetry: true, state: "not_sent" },
  });
  expect(
    await answerWithResult(
      id,
      { cardVersion: v3, options: ["send"] },
      appCall("tap-offline")
    )
  ).toMatchObject({ send: { state: "not_sent" } });
  expect(sendSpy).toHaveBeenCalledTimes(1);

  sendSpy.mockResolvedValueOnce(["$ev-reconnect"]);
  const [r1, r2] = await Promise.all([
    answerWithResult(
      id,
      { cardVersion: v3, options: ["send"] },
      appCall("tap-online")
    ),
    answerWithResult(
      id,
      { cardVersion: v3, options: ["send"] },
      appCall("tap-online")
    ),
  ]);
  expect(r1).toBe(r2);
  expect(r1).toMatchObject({
    send: { eventId: "$ev-reconnect", state: "sent" },
  });
  expect(sendSpy).toHaveBeenCalledTimes(2);

  await expect(
    answerWithResult(
      id,
      { cardVersion: v3, options: ["wait"] },
      appCall("dev-c")
    )
  ).rejects.toThrow("no longer open");
  expect(sendSpy).toHaveBeenCalledTimes(2);
});
