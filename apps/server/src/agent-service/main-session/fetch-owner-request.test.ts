import type { Mock } from "bun:test";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { mayHaveGone } from "../../core/refused";
import { setSettings, settings } from "../../core/settings";
import { buildServer } from "../../host/http/mcp";
import { capabilitiesAtConnector } from "../../host/http/mcp-tool";
import { MEMORY_READ_TOOLS } from "../../host/http/tools/memory-read-tools";
import * as openRequests from "../../host/open-requests/open-requests";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import type { MessageDraft, StoredDraft } from "../../memory/asks/draft";
import { cursorAt } from "../../memory/asks/draft";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import {
  submitOwnerRequest,
  withdrawRequestsForDeletedSources,
} from "../../memory/needs-owner/submit-owner-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import * as draftAsk from "../../memory/owner-requests/draft-ask";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import {
  Answered,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  Ran,
  SendStarted,
  SubmittedRequestDetails,
} from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { askDeepLinkOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { openAgentServiceStore } from "../store/agent-service-writes";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  ahead,
  on,
  ownerRequestFields,
  seeding,
  setup,
} from "../test-support/test-agent-service";

// `fetch("dec_…")` read boundary: open and settled submitted requests open for the owner's app and main session alone,
// honoring typed-card, deletion, hidden-source, send_back and deleted-origin withholding; workers and paired agents are refused.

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

const fetchTool = () => {
  const tool = MEMORY_READ_TOOLS.find((item) => item.name === "fetch");
  if (!tool) {
    throw new Error("missing fetch tool");
  }
  return tool;
};

const callFetch = async (
  args: Record<string, unknown>,
  server: ReturnType<typeof buildServer>,
  agent?: string
): Promise<unknown> =>
  await Reflect.apply(fetchTool().run, undefined, [
    args,
    { can: capabilitiesAtConnector(server, agent), server },
  ]);

const fetchText = async (
  args: Record<string, unknown>,
  server: ReturnType<typeof buildServer>,
  agent?: string
): Promise<string> => {
  const res = await callFetch(args, server, agent);
  return typeof res === "string" ? res : JSON.stringify(res);
};

const mainServer = () => {
  const s = buildServer("reads");
  s.isMainSession = true;
  return s;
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

const versionOf = async (id: string) => {
  const stored = readAll().get(id);
  if (!stored) {
    throw new Error(`missing card ${id}`);
  }
  return await readSubmittedRequestVersion(stored);
};

const appCall = () => ({
  reader: { clientId: "device-a", kind: "app" as const },
  report: () => undefined,
});

let t: TestAgentService;
let resolvedSpy: Mock<typeof draftAsk.resolveDraft>;
let sendSpy: Mock<typeof draftSend.sendDraft>;
const savedSettings = settings();

beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  t = setup();
  setSettings({ memory: null });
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
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${AGENT_SERVICE_STORE}${suffix}`, { force: true });
  }
});

afterAll(() => {
  setSettings({ memory: savedSettings.memory ?? null });
});

test("fetch('dec_…') opens submitted requests for main session and owner app alone; workers and paired agents are refused", async () => {
  const workerId = register(t.agentService, {
    brief: "Dinner worker",
    folder: t.dir,
    runtime: "pi",
  });
  const asg = on(t.agentService, workerId);
  const { id } = await submitAgentRequest(
    t.agentService,
    asg,
    draftSubmission()
  );
  const expectedVersion = await versionOf(id);

  for (const [label, server, ref] of [
    ["main bare", mainServer(), id],
    ["main life:", mainServer(), `life:${id}`],
    ["owner app", buildServer("connector"), id],
  ] as const) {
    expect(await callFetch({ id: ref }, server), label).toMatchObject({
      agent: workerId,
      assignment: asg.id,
      cardVersion: expectedVersion,
      draft: { channel: "whatsapp", text: "Can you meet at 6?" },
      question: "Send this to Kit?",
      ref: id,
      state: "open",
      title: "Dinner with Kit",
    });
  }

  expect(
    await fetchText({ at: clock().toISOString(), id }, mainServer())
  ).toContain("recording");
  expect(await fetchText({ id }, buildServer("reads"))).toContain(
    "not to fetch"
  );
  expect(await fetchText({ id }, buildServer("connector"), "agt_p")).toContain(
    "not to fetch"
  );
});

test("fetch('dec_…') exposes discarded, hand-edited, revising, pending-delivery, partial-send, queued and withdrawn states", async () => {
  const discarded = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Ana" },
  });
  await answerSubmittedRequest(discarded.id, ["discard"], undefined, {
    via: "connector",
  });
  const fetchedDiscarded = await callFetch({ id: discarded.id }, mainServer());
  expect(fetchedDiscarded).toMatchObject({
    answer: { options: ["discard"], via: "connector" },
    draft: { text: "Can you meet at 6?" },
    ref: discarded.id,
    state: "answered",
  });
  expect(fetchedDiscarded).not.toHaveProperty("cardVersion");

  const editable = await submitDraftCard("planner", {
    draft: { ...DRAFT, text: "Original text", to: "Ben" },
  });
  await editDraftByHand(editable.id, {
    bubbles: [{ i: 0, text: "Meet at 7 with a high chair?" }],
  });
  await askRevision(editable.id, "Make it warmer");
  const editedAt = readAll().get(editable.id)?.handEditedAt;
  expect(editedAt).toBeDefined();
  expect(await callFetch({ id: editable.id }, mainServer())).toMatchObject({
    draft: { text: "Meet at 7 with a high chair?" },
    handEditedAt: editedAt,
    revision: { state: "redoing", words: "Make it warmer" },
    state: "open",
  });

  const pending = await submitDraftCard("planner", {
    draft: { ...DRAFT, text: "On my way", to: "Cleo" },
  });
  recordDelivered(pending.id, { rules: ["test"], verdict: "deliver" });
  const holdSend = Promise.withResolvers<string[]>();
  sendSpy.mockImplementationOnce(async (_d, _txn, steps) => {
    await steps.beforeHandOff?.();
    return holdSend.promise;
  });
  const inFlight = answerWithResult(
    pending.id,
    { cardVersion: await versionOf(pending.id), options: ["send"] },
    appCall()
  );
  for (let i = 0; i < 40 && !readAll().get(pending.id)?.sendStarted; i += 1) {
    await Bun.sleep(5);
  }
  expect(await callFetch({ id: pending.id }, mainServer())).toMatchObject({
    ref: pending.id,
    send: null,
    sending: true,
    state: "answered",
  });
  holdSend.resolve(["$ev-pending"]);
  await inFlight;
  expect(await callFetch({ id: pending.id }, mainServer())).toMatchObject({
    send: { eventId: "$ev-pending", state: "sent" },
    state: "answered",
  });

  const multi = await submitDraftCard("planner", {
    draft: {
      bubbles: ["Part 1", "Part 2", "Part 3"],
      channel: "whatsapp",
      styleDigest: "none",
      to: "Dan",
    },
  });
  recordDelivered(multi.id, { rules: ["test"], verdict: "deliver" });
  sendSpy.mockRejectedValueOnce(
    Object.assign(
      mayHaveGone("1 of its 3 parts were sent, the next was not sent"),
      { sentIds: ["$b1"], stopped: { of: 3, sent: 1, why: "Kit wrote since" } }
    )
  );
  await answerWithResult(
    multi.id,
    { cardVersion: await versionOf(multi.id), options: ["send"] },
    appCall()
  );
  expect(sendSpy).toHaveBeenCalledTimes(2);
  expect(await callFetch({ id: multi.id }, mainServer())).toMatchObject({
    send: {
      state: "may_have_gone",
      stopped: { of: 3, sent: 1, why: "Kit wrote since" },
    },
    state: "answered",
  });
  const remainder = [...readAll().values()].find(
    (d) => d.remainderOf === multi.id
  );
  expect(
    await callFetch({ id: remainder?.id ?? "" }, mainServer())
  ).toMatchObject({
    draft: { bubbles: ["Part 2", "Part 3"] },
    remainderOf: multi.id,
    state: "open",
  });

  const toWithdraw = await submitDraftCard("planner", {
    draft: { ...DRAFT, text: "Cancel me", to: "Hana" },
  });
  await submitOwnerRequest("planner", {
    why: "No longer needed",
    withdraw: toWithdraw.id,
  });
  const fetchedWithdrawn = await callFetch({ id: toWithdraw.id }, mainServer());
  expect(fetchedWithdrawn).toMatchObject({
    draft: { text: "Cancel me" },
    ref: toWithdraw.id,
    state: "withdrawn",
    withdrawn: { why: "No longer needed" },
  });
  expect(fetchedWithdrawn).not.toHaveProperty("cardVersion");

  const aheadCard = await submitDraftCard("planner-a", {
    draft: { ...DRAFT, text: "First message", to: "Jude" },
  });
  const waitingCard = await submitDraftCard("planner-b", {
    draft: { ...DRAFT, text: "Second message", to: "Jude" },
  });
  appendJsonl(OWNER_REQUESTS, SendStarted, [
    {
      at: clock().toISOString(),
      id: aheadCard.id,
      kind: "send-started",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);
  expect(await callFetch({ id: waitingCard.id }, mainServer())).toMatchObject({
    ref: waitingCard.id,
    state: "waiting",
  });
});

test("typed cards, hidden sources, deletions, deleted origin entries and send_back cards are withheld from fetch('dec_…')", async () => {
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
  const hostDb = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    seeding(hostDb).run(
      "insert into thread_entry (asked_at, words, answer, reactions, refs, deleted_at) values (?, null, null, '[]', ?, ?)",
      [
        clock().toISOString(),
        JSON.stringify([deletedOriginCard.id]),
        clock().toISOString(),
      ]
    );
  } finally {
    hostDb.close();
  }

  for (const hiddenId of [
    typed.id,
    sentBack.id,
    deletedCard.id,
    deletedOriginCard.id,
  ]) {
    expect(await fetchText({ id: hiddenId }, mainServer())).toContain(
      `no request ${hiddenId}`
    );
  }

  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect(await fetchText({ id: visible.id }, mainServer())).toContain("hidden");
});

test("fetch('dec_…') withholds unsafe open payment cards, sanitizes closed payment cards and strips raw admin output", async () => {
  const paymentId = "dec_a1b2c3d4e5f6";
  const unverifiedAccount = "444-5-66666-7";
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [
    {
      ask: "Pay invoice",
      asker: "planner",
      at: clock().toISOString(),
      context: `Transfer 4,500 THB to account ${unverifiedAccount} per [message](life:msg:whatsapp|whatsapp:1550002@s.whatsapp.net/missing-msg).`,
      deadline: ahead(DAY),
      id: paymentId,
      kind: "asked",
      links: [],
      needs: [
        { currency: "THB", kind: "amount", value: 4500 },
        {
          bank: "Kasikorn",
          holder: "Coral Supplier",
          kind: "account",
          number: unverifiedAccount,
        },
      ],
      onSilence: "wait",
      options: [
        { id: "paid", label: "Paid" },
        { id: "skip", label: "Skip" },
      ],
      question: `Pay ${unverifiedAccount}?`,
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: `Transfer to ${unverifiedAccount}`,
    },
  ]);
  recordDelivered(paymentId, { rules: ["test"], verdict: "deliver" });

  // Open unsafe payment card is withheld completely (never returned sanitized or with a bogus cardVersion).
  const openPaymentText = await fetchText({ id: paymentId }, mainServer());
  expect(openPaymentText).toContain(`no request ${paymentId}`);
  expect(openPaymentText).not.toContain(unverifiedAccount);

  // Once closed, historical outcome is preserved while unverified payment details, cardVersion and confirm are stripped.
  await answerSubmittedRequest(paymentId, ["paid"], undefined, {
    via: "connector",
  });
  const closedPayment = await callFetch({ id: paymentId }, mainServer());
  const closedPaymentJson = JSON.stringify(closedPayment);
  expect(closedPayment).toMatchObject({
    answer: { options: ["paid"], via: "connector" },
    ref: paymentId,
    state: "answered",
  });
  expect(closedPayment).not.toHaveProperty("cardVersion");
  expect(closedPayment).not.toHaveProperty("confirm");
  expect(closedPaymentJson).not.toContain(unverifiedAccount);

  // Closed admin card strips raw command output and exitCode, keeping only the safe lastLine summary.
  const adminId = "dec_b2c3d4e5f6a1";
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [
    {
      ask: "Run maintenance",
      asker: "planner",
      at: clock().toISOString(),
      context: "Needs one admin step.",
      deadline: ahead(DAY),
      id: adminId,
      kind: "asked",
      links: [],
      needs: [
        { affects: "Check state", command: ["echo", "ok"], kind: "admin" },
      ],
      onSilence: "wait",
      options: [
        { id: "run", label: "Run once", runsAdmin: true },
        { id: "no", label: "No" },
      ],
      question: "Run this once?",
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Admin check",
    },
  ]);
  appendJsonl(OWNER_REQUESTS, Answered, [
    {
      at: clock().toISOString(),
      id: adminId,
      kind: "answered",
      options: ["run"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      via: "connector",
    },
  ]);
  appendJsonl(OWNER_REQUESTS, Ran, [
    {
      at: clock().toISOString(),
      exitCode: 0,
      id: adminId,
      kind: "ran",
      lastLine: "All clear",
      output: "SECRET_SUDO_STDOUT_999\nAll clear",
      result: "done",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);
  const closedAdmin = await callFetch({ id: adminId }, mainServer());
  const closedAdminJson = JSON.stringify(closedAdmin);
  expect(closedAdmin).toMatchObject({
    ran: { error: null, lastLine: "All clear", result: "done" },
    ref: adminId,
    state: "answered",
  });
  expect(closedAdmin).not.toHaveProperty("cardVersion");
  expect(closedAdmin).not.toHaveProperty("confirm");
  expect(closedAdminJson).not.toContain("SECRET_SUDO_STDOUT_999");
  expect(closedAdminJson).not.toContain("exitCode");
});

test("fetch('dec_…') reuses canonical open projection for confirm, cardVersion, deepLink, laterUntil and fails closed when omitted", async () => {
  const deferred = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Lena" },
  });
  recordDelivered(deferred.id, { rules: ["test"], verdict: "deliver" });
  const laterUntil = ahead(HOUR);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: clock().toISOString(),
      kind: "deferred",
      ref: deferred.id,
      schemaVersion: 1,
      until: laterUntil,
    },
  ]);

  const canonicalOpen = (await openRequests.readOpenRequests()).find(
    (c) => c.ref === deferred.id
  );
  if (canonicalOpen === undefined) {
    throw new Error(`expected canonical open card for ${deferred.id}`);
  }
  const expectedVersion = await versionOf(deferred.id);
  expect(canonicalOpen.cardVersion).toBe(expectedVersion);

  const fetchedDeferred = await callFetch({ id: deferred.id }, mainServer());
  expect(fetchedDeferred).toMatchObject({
    cardVersion: expectedVersion,
    deepLink: askDeepLinkOf(deferred.id),
    laterUntil,
    ref: deferred.id,
    state: "open",
  });

  // Canonical open card carrying a guessed-recipient `confirm` sub-card preserves it rather than hardcoding `confirm: []`.
  const guessedConfirm = {
    ...canonicalOpen,
    confirm: [],
    group: "guessed person" as const,
    kind: "person" as const,
    question: "Is Lena Moreau Lena?",
    ref: "person:inf_lena",
  };
  const openSpy = spyOn(openRequests, "readOpenRequests").mockResolvedValueOnce(
    [{ ...canonicalOpen, confirm: [guessedConfirm] }]
  );
  try {
    const withConfirm = await callFetch({ id: deferred.id }, mainServer());
    expect(withConfirm).toMatchObject({
      cardVersion: expectedVersion,
      confirm: [{ group: "guessed person", ref: "person:inf_lena" }],
      ref: deferred.id,
      state: "open",
    });
  } finally {
    openSpy.mockRestore();
  }

  // If canonical open-request checks omit an open card, `fetch` fails closed instead of hand-rolling a projection.
  const emptySpy = spyOn(
    openRequests,
    "readOpenRequests"
  ).mockResolvedValueOnce([]);
  try {
    expect(await fetchText({ id: deferred.id }, mainServer())).toContain(
      `no request ${deferred.id}`
    );
  } finally {
    emptySpy.mockRestore();
  }
});

test("fetch('dec_…') withholds STEP_DELETED withdrawals and fails closed when agent-service store is unreadable", async () => {
  const stepDeleted = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Avery Example" },
  });
  recordDelivered(stepDeleted.id, { rules: ["test"], verdict: "deliver" });
  await withdrawRequestsForDeletedSources([stepDeleted.id], clock());
  expect(await fetchText({ id: stepDeleted.id }, mainServer())).toContain(
    `no request ${stepDeleted.id}`
  );

  const visible = await submitDraftCard("planner", {
    draft: { ...DRAFT, to: "Nora" },
  });
  recordDelivered(visible.id, { rules: ["test"], verdict: "deliver" });
  expect(await callFetch({ id: visible.id }, mainServer())).toMatchObject({
    ref: visible.id,
    state: "open",
  });

  // Corrupt the agent-service store on disk: origin-entry deletion cannot be verified, so `fetch` fails closed.
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  writeFileSync(AGENT_SERVICE_STORE, "not a sqlite database");
  expect(await fetchText({ id: visible.id }, mainServer())).toContain(
    `no request ${visible.id}`
  );
});
