import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { Caller } from "../../host/connector/tool-call";
import { connectorCallerOf } from "../../host/http/tools/shared-write";
import { submitRequestAtConnector } from "../../host/http/tools/submit-request-for-owner";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import { answerWithResult } from "../../host/owner-requests/answer-result";
import { undoAnswer } from "../../host/owner-requests/answer-undo";
import {
  FACE_ID_DEADLINE_MS,
  faceIdRequestOf,
  requestOwnerFaceId,
} from "../../host/owner-requests/face-id-check";
import { sendNowProblemOf } from "../../host/owner-requests/send-on-his-ask";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { cardVersionOf } from "../../memory/owner-requests/owner-request-version";
import { VERIFIES_OWNER_ONLY_REFUSAL } from "../../memory/owner-requests/request-submission";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { register } from "../assignments/assignment-writes";
import { sendRefusalOf } from "../runtimes/tool-guard";
import {
  seeding,
  setup as setupAgentService,
} from "../test-support/test-agent-service";
import { agentToolCallerOf } from "./agent-tool-caller";

const ToolCallRpcResult = z.object({
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});
type ToolCallRpcResult = z.infer<typeof ToolCallRpcResult>;

const clean = () => {
  setSystemTime();
  for (const f of [OWNER_REQUESTS, CORRECTIONS]) {
    rmSync(f, { force: true });
  }
};

afterEach(clean);

const baseCaller = (isHisPhone = false): Caller => ({
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: true,
    requiresSaid: false,
    word: "his",
    writesQuietLine: false,
  },
  isBudgeted: false,
  isHisPhone,
  reader: { clientId: "claude-client", kind: "app" },
  report: () => undefined,
  server: { mode: "connector" },
});

const ownerConnectorCaller = () => connectorCallerOf(baseCaller(false));

const answerCall = (isHisPhone: boolean) => ({
  isHisPhone,
  reader: {
    clientId: isHisPhone ? "phone-client" : "claude-client",
    kind: "app" as const,
  },
  report: () => undefined,
});

const callMcp = async (
  bearer: string,
  name: string,
  args: Record<string, unknown>
): Promise<ToolCallRpcResult> => {
  const res = await rpc(bearer, "tools/call", { arguments: args, name });
  return ToolCallRpcResult.parse(res.json);
};

const askFaceIdCard = async (now = clock()) => {
  const { id } = await submitOwnerRequest(
    OWNER_ASKER,
    faceIdRequestOf("Share your passport number", "Asked from Ask Life.", now),
    now,
    undefined,
    { verifiesOwner: true }
  );
  const open = await readOpenRequestForOwner(id);
  return { cardVersion: open.cardVersion, id, open };
};

const firstAssignmentOf = (
  db: ReturnType<typeof setupAgentService>["agentService"]["db"],
  agentId: string
): AssignmentRow => {
  const row = db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ?"
    )
    .get(agentId);
  const full = row ? assignmentOf(db, row.id) : null;
  if (!full) {
    throw new Error(`missing assignment for ${agentId}`);
  }
  return full;
};

describe("verifiesOwner option mark invariants", () => {
  test("refused on submit_request_for_owner on both connector and agent tool server doors", async () => {
    const rawCard = faceIdRequestOf(
      "Read bank details",
      "Asked from Ask Life.",
      clock()
    );

    // Connector door (direct + MCP)
    await expect(
      submitRequestAtConnector(ownerConnectorCaller(), rawCard, undefined)
    ).rejects.toThrow(VERIFIES_OWNER_ONLY_REFUSAL);
    const body = await callMcp(
      await token(),
      "submit_request_for_owner",
      rawCard
    );
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("request_owner_face_id");

    // Agent tool server door (main session and worker)
    const { agentService } = setupAgentService();
    const mainId = register(agentService, {
      brief: "Test main",
      runtime: "fake",
    });
    seeding(agentService.db).run(
      "update agent set role = 'main' where id = ?",
      [mainId]
    );
    const mainAgent: AgentRow | null = agentOf(agentService.db, mainId);
    const mainAssignment = firstAssignmentOf(agentService.db, mainId);
    const mainCaller = agentToolCallerOf(
      agentService,
      mainAgent,
      mainAssignment,
      undefined,
      baseCaller()
    );
    await expect(mainCaller.submitRequestForOwner(rawCard)).rejects.toThrow(
      VERIFIES_OWNER_ONLY_REFUSAL
    );

    const workerId = register(agentService, {
      brief: "Test worker",
      runtime: "fake",
    });
    const workerAgent = agentOf(agentService.db, workerId);
    const workerAssignment = firstAssignmentOf(agentService.db, workerId);
    const workerCaller = agentToolCallerOf(
      agentService,
      workerAgent,
      workerAssignment,
      undefined,
      baseCaller()
    );
    await expect(workerCaller.submitRequestForOwner(rawCard)).rejects.toThrow(
      VERIFIES_OWNER_ONLY_REFUSAL
    );
  });

  test("counts in the one-mark rule and refuses onSilence, multiSelect, draft, icon, and duplicates", async () => {
    const base = faceIdRequestOf(
      "Confirm personal action",
      "Asked from Ask Life.",
      clock()
    );

    for (const extra of [
      { outgoing: true },
      { ends: "step" },
      { adds: true },
      { looks: true },
      { takes: "note" },
    ]) {
      await expect(
        submitOwnerRequest(
          OWNER_ASKER,
          {
            ...base,
            options: [
              {
                id: "confirm",
                label: "It's me",
                verifiesOwner: true,
                ...extra,
              },
              { icon: "no", id: "decline", label: "Not me" },
            ],
          },
          undefined,
          undefined,
          { verifiesOwner: true }
        )
      ).rejects.toThrow("no other mark");
    }

    await expect(
      submitOwnerRequest(
        OWNER_ASKER,
        { ...base, onSilence: "confirm" },
        undefined,
        undefined,
        { verifiesOwner: true }
      )
    ).rejects.toThrow("`onSilence` never takes a `verifiesOwner` option");

    await expect(
      submitOwnerRequest(
        OWNER_ASKER,
        { ...base, multiSelect: true },
        undefined,
        undefined,
        { verifiesOwner: true }
      )
    ).rejects.toThrow("multiSelect");

    await expect(
      submitOwnerRequest(
        OWNER_ASKER,
        {
          ...base,
          options: [
            {
              icon: "start",
              id: "confirm",
              label: "It's me",
              verifiesOwner: true,
            },
            { icon: "no", id: "decline", label: "Not me" },
          ],
        },
        undefined,
        undefined,
        { verifiesOwner: true }
      )
    ).rejects.toThrow("has no `icon`");

    await expect(
      submitOwnerRequest(
        OWNER_ASKER,
        {
          ...base,
          options: [
            { id: "confirm", label: "It's me", verifiesOwner: true },
            { id: "confirm2", label: "Also me", verifiesOwner: true },
          ],
        },
        undefined,
        undefined,
        { verifiesOwner: true }
      )
    ).rejects.toThrow("at most one `verifiesOwner` option");
  });

  test("revises and hand edit can neither add nor strip verifiesOwner; cardVersion binds it; sendNow refuses it", async () => {
    const { cardVersion, id } = await askFaceIdCard();

    await expect(
      editDraftByHand(id, { bubbles: [{ i: 0, text: "Edited" }] }, clock(), {
        named: cardVersion,
      })
    ).rejects.toThrow("Face ID check cannot be edited by hand");

    await expect(
      submitOwnerRequest(OWNER_ASKER, {
        ask: "Confirm",
        changed: ["edit:words"],
        context: "Trying to strip verifiesOwner",
        deadline: new Date(clock().getTime() + 10 * MIN).toISOString(),
        onSilence: null,
        options: [
          { id: "confirm", label: "It's me" },
          { icon: "no", id: "decline", label: "Not me" },
        ],
        question: "Confirm it's you?",
        recommended: "confirm",
        revises: id,
        title: "Confirm it's you",
      })
    ).rejects.toThrow("Face ID check and cannot be revised");

    const common = {
      about: [],
      draft: null,
      goal: null,
      group: "agent question" as const,
      ref: id,
      subject: null,
    };
    const withMark = cardVersionOf({
      ...common,
      options: [
        { id: "confirm", label: "It's me", takes: null, verifiesOwner: true },
      ],
    });
    const withoutMark = cardVersionOf({
      ...common,
      options: [{ id: "confirm", label: "It's me", takes: null }],
    });
    expect(withMark).not.toBe(withoutMark);

    const stored = readAll().get(id);
    if (stored === undefined) {
      throw new Error(`expected stored card ${id}`);
    }
    const problem = sendNowProblemOf(stored, {
      isGuess: () => false,
      resolve: () => null,
    });
    expect("why" in problem).toBe(true);
  });
});

describe("pickProblemOf guard across every input class", () => {
  test("phone + ownerVerified passes; phone without it, other token, agent token, and CLI/direct session are all refused", async () => {
    const { cardVersion, id, open } = await askFaceIdCard();

    // 1. Direct answerSubmittedRequest (default isOwnerVerified = false) -> refused
    await expect(
      answerSubmittedRequest(id, ["confirm"], undefined, {
        version: { named: cardVersion, shown: cardVersion },
        via: "connector",
      })
    ).rejects.toThrow("Confirm on your phone or Mac.");

    // 2. CLI / session path (`via: "session"`) even with ownerVerified on OwnerAnswer -> refused
    await expect(
      answerRequestForOwner(
        open,
        { cardVersion, options: ["confirm"], ownerVerified: true },
        "session"
      )
    ).rejects.toThrow("Confirm on your phone or Mac.");

    // 3. Phone token WITHOUT ownerVerified (e.g. Android or notification tap) -> refused
    await expect(
      answerWithResult(
        id,
        { cardVersion, options: ["confirm"] },
        answerCall(true)
      )
    ).rejects.toThrow("Confirm on your phone or Mac.");

    // 4. Non-phone owner token (claude.ai / ChatGPT / Mac) even WITH ownerVerified: true -> refused
    await expect(
      answerWithResult(
        id,
        { cardVersion, options: ["confirm"], ownerVerified: true },
        answerCall(false)
      )
    ).rejects.toThrow("Confirm on your phone or Mac.");

    // 5. MCP with non-phone owner token -> refused
    const otherRes = await callMcp(
      await token({ agent: undefined, phone: false }),
      "answer_request_for_owner",
      {
        cardVersion,
        options: ["confirm"],
        ownerVerified: true,
        ref: id,
      }
    );
    expect(otherRes.result?.isError).toBe(true);
    expect(otherRes.result?.content?.[0]?.text).toContain(
      "Confirm on your phone or Mac."
    );

    // 6. Agent token calling answer_request_for_owner -> refused
    const agentRes = await callMcp(
      await token({ agent: "agt_external" }),
      "answer_request_for_owner",
      {
        cardVersion,
        options: ["confirm"],
        ownerVerified: true,
        ref: id,
      }
    );
    expect(agentRes.result?.isError).toBe(true);

    // 7. Phone token + ownerVerified + note -> refused (wordless confirmation only)
    await expect(
      answerWithResult(
        id,
        {
          cardVersion,
          note: "it is me",
          options: ["confirm"],
          ownerVerified: true,
        },
        answerCall(true)
      )
    ).rejects.toThrow("takes no words");

    // 8. Paired phone token + ownerVerified: true -> succeeds!
    const phoneRes = await callMcp(
      await token({ agent: undefined, phone: true }),
      "answer_request_for_owner",
      {
        cardVersion,
        options: ["confirm"],
        ownerVerified: true,
        ref: id,
      }
    );
    expect(phoneRes.result?.isError).toBe(false);
    expect(readSubmittedRequestById(id)?.state).toBe("answered");
  });
});

describe("request_owner_face_id wait loop, outcomes, ref resume, undo, and unavailable", () => {
  test("returns unavailable at once with no paired phone and creates no card", async () => {
    const beforeCount = readAll().size;
    const res = await requestOwnerFaceId(
      { why: "Look up passport number" },
      ownerConnectorCaller(),
      { hasPhone: () => false, waitMs: 50 }
    );
    expect(res.status).toBe("unavailable");
    expect(readAll().size).toBe(beforeCount);
  });

  test("bounded wait returns pending with ref, resumes on ref, and settles on phone Face ID; undo revokes verified", async () => {
    const caller = ownerConnectorCaller();
    let nowMs = Date.parse("2026-12-21T10:00:00.000Z");
    setSystemTime(new Date(nowMs));
    const fakeNow = () => new Date(nowMs);
    const fakeSleep = (ms: number): Promise<void> => {
      nowMs += ms;
      setSystemTime(new Date(nowMs));
      return Promise.resolve();
    };

    const first = await requestOwnerFaceId(
      { why: "Read personal medical note" },
      caller,
      {
        hasPhone: () => true,
        now: fakeNow,
        pollMs: 100,
        sleep: fakeSleep,
        waitMs: 250,
      }
    );
    expect(first.status).toBe("pending");
    if (first.status !== "pending") {
      throw new Error("expected pending");
    }
    const { ref } = first;
    expect(ref).toMatch(/^dec_[0-9a-f]{12}$/);

    // Later answer keeps it pending (never verified)
    const openBeforeLater = await readOpenRequestForOwner(ref);
    await answerWithResult(
      ref,
      { cardVersion: openBeforeLater.cardVersion, options: ["later"] },
      answerCall(true)
    );
    const afterLater = await requestOwnerFaceId({ ref }, caller, {
      hasPhone: () => true,
      now: fakeNow,
      pollMs: 50,
      sleep: fakeSleep,
      waitMs: 50,
    });
    expect(afterLater.status).toBe("pending");

    // Resume on ref while phone answers with Face ID mid-wait (proves no lock is held during wait)
    const open = await readOpenRequestForOwner(ref);
    let answeredInPoll = false;
    const verified = await requestOwnerFaceId({ ref }, caller, {
      hasPhone: () => true,
      now: fakeNow,
      pollMs: 50,
      sleep: async (ms: number) => {
        nowMs += ms;
        setSystemTime(new Date(nowMs));
        if (!answeredInPoll) {
          answeredInPoll = true;
          await answerWithResult(
            ref,
            {
              cardVersion: open.cardVersion,
              options: ["confirm"],
              ownerVerified: true,
            },
            answerCall(true)
          );
        }
      },
      waitMs: 500,
    });
    expect(verified.status).toBe("verified");
    expect(verified.ref).toBe(ref);

    // Undo revokes the verified answer: a subsequent ref read is no longer verified
    await undoAnswer(ref);
    const afterUndo = await requestOwnerFaceId({ ref }, caller, {
      hasPhone: () => true,
      now: fakeNow,
      pollMs: 50,
      sleep: fakeSleep,
      waitMs: 50,
    });
    expect(afterUndo.status).toBe("pending");
  });

  test("a second Face ID card on the same subject never reads the first card's verified answer", async () => {
    const now = clock();
    const askOn = async (why: string) => {
      const { id } = await submitOwnerRequest(
        OWNER_ASKER,
        {
          ...faceIdRequestOf(why, "Asked from Ask Life.", now),
          subject: "project:home",
        },
        now,
        undefined,
        { verifiesOwner: true }
      );
      return id;
    };
    const first = await askOn("Read personal medical note");
    const open = await readOpenRequestForOwner(first);
    await answerWithResult(
      first,
      {
        cardVersion: open.cardVersion,
        options: ["confirm"],
        ownerVerified: true,
      },
      answerCall(true)
    );
    const second = await askOn("Read bank balance");
    const waited = await requestOwnerFaceId(
      { ref: second },
      ownerConnectorCaller(),
      {
        hasPhone: () => true,
        pollMs: 50,
        sleep: () => Promise.resolve(),
        waitMs: 50,
      }
    );
    expect(waited).toMatchObject({ ref: second, status: "pending" });
  });

  test("returns answered_without_face_id for words-only, declined for plain no, withdrawn, and expired", async () => {
    const caller = ownerConnectorCaller();
    const baseNow = clock();

    // 1. Words-only answer -> answered_without_face_id
    const wordsCard = await askFaceIdCard(baseNow);
    await answerWithResult(
      wordsCard.id,
      {
        cardVersion: wordsCard.cardVersion,
        note: "Yes it's me, go ahead",
        options: [],
      },
      answerCall(true)
    );
    const wordsRes = await requestOwnerFaceId({ ref: wordsCard.id }, caller, {
      hasPhone: () => true,
      waitMs: 10,
    });
    expect(wordsRes).toMatchObject({
      note: "Yes it's me, go ahead",
      ref: wordsCard.id,
      status: "answered_without_face_id",
    });

    // 2. Plain no -> declined
    const noCard = await askFaceIdCard(baseNow);
    await answerWithResult(
      noCard.id,
      { cardVersion: noCard.cardVersion, options: ["decline"] },
      answerCall(true)
    );
    const noRes = await requestOwnerFaceId({ ref: noCard.id }, caller, {
      hasPhone: () => true,
      waitMs: 10,
    });
    expect(noRes).toMatchObject({
      ref: noCard.id,
      status: "declined",
    });

    // 3. Withdrawn -> withdrawn
    const withdrawnCard = await askFaceIdCard(baseNow);
    await submitOwnerRequest(OWNER_ASKER, {
      why: "No longer needed",
      withdraw: withdrawnCard.id,
    });
    const withdrawnRes = await requestOwnerFaceId(
      { ref: withdrawnCard.id },
      caller,
      { hasPhone: () => true, waitMs: 10 }
    );
    expect(withdrawnRes).toMatchObject({
      ref: withdrawnCard.id,
      status: "withdrawn",
      why: "No longer needed",
    });

    // 4. Past deadline -> expired
    const expiredCard = await askFaceIdCard(baseNow);
    const expiredRes = await requestOwnerFaceId(
      { ref: expiredCard.id },
      caller,
      {
        hasPhone: () => true,
        now: () => new Date(baseNow.getTime() + FACE_ID_DEADLINE_MS + 1000),
        waitMs: 10,
      }
    );
    expect(expiredRes).toMatchObject({
      ref: expiredCard.id,
      status: "expired",
    });
  });

  test("refuses non-Face-ID refs and another agent's Face ID ref; worker cards go through submitAgentRequest", async () => {
    const caller = ownerConnectorCaller();

    const plain = await submitOwnerRequest(OWNER_ASKER, {
      ask: "Pick one",
      context: "Plain question",
      deadline: new Date(clock().getTime() + 10 * MIN).toISOString(),
      onSilence: null,
      options: [
        { id: "a", label: "A" },
        { icon: "no", id: "b", label: "B" },
      ],
      question: "A or B?",
      recommended: "a",
      title: "Pick one",
    });
    await expect(
      requestOwnerFaceId({ ref: plain.id }, caller, { hasPhone: () => true })
    ).rejects.toThrow("is no Face ID check");

    const { agentService } = setupAgentService();
    const workerId = register(agentService, {
      brief: "Worker test",
      runtime: "fake",
    });
    const workerAgent = agentOf(agentService.db, workerId);
    const assignment = firstAssignmentOf(agentService.db, workerId);
    const workerCaller = agentToolCallerOf(
      agentService,
      workerAgent,
      assignment,
      undefined,
      baseCaller()
    );
    let nowMs = clock().getTime();
    const pending = await requestOwnerFaceId(
      { why: "Check personal finance details" },
      workerCaller,
      {
        hasPhone: () => true,
        now: () => new Date(nowMs),
        pollMs: 10,
        sleep: (ms: number): Promise<void> => {
          nowMs += ms;
          return Promise.resolve();
        },
        waitMs: 20,
      }
    );
    expect(pending.status).toBe("pending");
    if (pending.status !== "pending") {
      throw new Error("expected pending");
    }
    const stored = readAll().get(pending.ref);
    expect(stored?.agent).toBe(workerId);
    expect(stored?.assignment).toBe(assignment.id);
    expect(stored?.delivered?.verdict).toBe("deliver");
    expect(stored?.delivered?.silent).toBeUndefined();

    // Another caller cannot read this worker's Face ID check
    await expect(
      requestOwnerFaceId({ ref: pending.ref }, caller, { hasPhone: () => true })
    ).rejects.toThrow("was asked by another agent");
  });

  test("send guard refuses request_owner_face_id on connector MCP and allows it on agent_service", () => {
    const facts = {};
    expect(
      sendRefusalOf(
        {
          tool_input: { why: "personal" },
          tool_name: "mcp__life__request_owner_face_id",
        },
        facts
      )
    ).toContain("Life's send guard refused this");
    expect(
      sendRefusalOf(
        {
          tool_input: { why: "personal" },
          tool_name: "mcp__agent_service__request_owner_face_id",
        },
        facts
      )
    ).toBeUndefined();
  });
});
