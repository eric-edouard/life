import { describe, expect, test } from "bun:test";

import type { SubmittedRequestForOwner } from "../../../memory/owner-requests/submitted-request-events";
import { createT3ApprovalBridge } from "./t3-approval-bridge";
import type { T3RuntimeRequestDecision } from "./t3-wire";

const makeTurnItem = (
  requestId: string,
  overrides: Record<string, unknown> = {}
) => ({
  event: {
    payload: {
      id: `item-${requestId}`,
      prompt: "rm -rf /tmp/demo",
      reason: "Clean temporary build output",
      requestId,
      requestKind: "command" as const,
      runId: "run-1",
      status: "waiting",
      type: "approval_request",
      ...overrides,
    },
    type: "turn-item.updated" as const,
  },
  kind: "event" as const,
  sequence: 1,
});

const makeRuntimeRequest = (
  id: string,
  overrides: Record<string, unknown> = {}
) => ({
  event: {
    payload: {
      id,
      kind: "approval",
      status: "pending",
      ...overrides,
    },
    type: "runtime-request.updated" as const,
  },
  kind: "event" as const,
  sequence: 2,
});

const waitFor = async (check: () => boolean, limitMs = 2000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > limitMs) {
      throw new Error("timed out waiting for condition");
    }
    await new Promise<void>((r) => {
      setTimeout(r, 10);
    });
  }
};

describe("createT3ApprovalBridge", () => {
  test("Allow sends accept using real T3 wire shapes", async () => {
    const responses: {
      decision: T3RuntimeRequestDecision;
      requestId: string;
      threadId: string;
    }[] = [];
    const submitted: Record<string, unknown>[] = [];
    let card: SubmittedRequestForOwner | undefined;

    const bridge = createT3ApprovalBridge({
      client: {
        respondRuntimeRequest: (threadId, requestId, decision) => {
          responses.push({ decision, requestId, threadId });
          return Promise.resolve();
        },
      },
      deps: {
        pollMs: 10,
        readCard: () => card,
        submitCard: ((_asker: string, req: Record<string, unknown>) => {
          submitted.push(req);
          return Promise.resolve({ id: "dec_allow_1" });
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "ask_life",
      turnId: 7,
    });

    bridge.hear("life-main-1", makeTurnItem("req-1"));
    bridge.hear("life-main-1", makeRuntimeRequest("req-1"));
    await waitFor(() => submitted.length === 1);

    expect(submitted[0]?.question).toBe("Allow command?");
    expect(String(submitted[0]?.context)).toContain("rm -rf /tmp/demo");
    expect(String(submitted[0]?.context)).toContain(
      "Reason: Clean temporary build output"
    );

    card = {
      answer: {
        at: new Date().toISOString(),
        id: "dec_allow_1",
        kind: "answered",
        options: ["allow"],
        schemaVersion: 3,
        via: "connector",
      },
      state: "answered",
    } as unknown as SubmittedRequestForOwner;

    await waitFor(() => responses.length === 1);
    expect(responses).toEqual([
      { decision: "accept", requestId: "req-1", threadId: "life-main-1" },
    ]);
    expect(bridge.usedSessionApproval().size).toBe(0);
    await bridge.close();
  });

  test("For this task sends camelCase acceptForSession and tracks root and child threadIds", async () => {
    const responses: {
      decision: T3RuntimeRequestDecision;
      requestId: string;
      threadId: string;
    }[] = [];
    const cards = new Map<string, SubmittedRequestForOwner>();
    let n = 0;

    const bridge = createT3ApprovalBridge({
      client: {
        respondRuntimeRequest: (threadId, requestId, decision) => {
          responses.push({ decision, requestId, threadId });
          return Promise.resolve();
        },
      },
      deps: {
        pollMs: 10,
        readCard: (id) => cards.get(id),
        submitCard: (() => {
          const id = `dec_task_${++n}`;
          cards.set(id, {
            answer: {
              at: new Date().toISOString(),
              id,
              kind: "answered",
              options: ["allow_task"],
              schemaVersion: 3,
              via: "connector",
            },
            state: "answered",
          } as unknown as SubmittedRequestForOwner);
          return Promise.resolve({ id });
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "worker",
      turnId: 9,
    });

    bridge.hear(
      "child-thread-1",
      makeTurnItem("req-child", {
        prompt: "Edit README.md",
        requestKind: "file-change",
      })
    );
    bridge.hear("child-thread-1", makeRuntimeRequest("req-child"));

    await waitFor(() => responses.length === 1);
    expect(responses).toEqual([
      {
        decision: "acceptForSession",
        requestId: "req-child",
        threadId: "child-thread-1",
      },
    ]);
    expect([...bridge.usedSessionApproval()]).toEqual(["child-thread-1"]);
    await bridge.close();
  });

  test("Not now sends decline, and card-submit errors fail closed to decline", async () => {
    const responses: {
      decision: T3RuntimeRequestDecision;
      requestId: string;
      threadId: string;
    }[] = [];

    const bridge = createT3ApprovalBridge({
      client: {
        respondRuntimeRequest: (threadId, requestId, decision) => {
          responses.push({ decision, requestId, threadId });
          return Promise.resolve();
        },
      },
      deps: {
        pollMs: 10,
        submitCard: (() =>
          Promise.reject(new Error("disk full"))) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "ask_life",
    });

    bridge.hear("life-main-1", makeRuntimeRequest("req-fail"));
    await waitFor(() => responses.length === 1);
    expect(responses).toEqual([
      { decision: "decline", requestId: "req-fail", threadId: "life-main-1" },
    ]);
    await bridge.close();
  });

  test("expiry sends cancel without waiting forever, and close() withdraws open cards", async () => {
    const responses: {
      decision: T3RuntimeRequestDecision;
      requestId: string;
      threadId: string;
    }[] = [];
    const withdrawals: Record<string, unknown>[] = [];
    let nowMs = 1_000_000;

    const bridge = createT3ApprovalBridge({
      client: {
        respondRuntimeRequest: (threadId, requestId, decision) => {
          responses.push({ decision, requestId, threadId });
          return Promise.resolve();
        },
      },
      deps: {
        now: () => new Date(nowMs),
        pollMs: 10,
        readCard: () => undefined,
        submitCard: ((_asker: string, req: Record<string, unknown>) => {
          if ("withdraw" in req) {
            withdrawals.push(req);
            return Promise.resolve({ id: String(req.withdraw) });
          }
          return Promise.resolve({ id: "dec_exp_1" });
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
        timeoutMs: 50,
      },
      source: "worker",
    });

    bridge.hear("worker-1", makeTurnItem("req-exp"));
    bridge.hear("worker-1", makeRuntimeRequest("req-exp"));
    await new Promise<void>((r) => {
      setTimeout(r, 25);
    });
    nowMs += 100;
    await waitFor(() => responses.length === 1);
    expect(responses).toEqual([
      { decision: "cancel", requestId: "req-exp", threadId: "worker-1" },
    ]);

    // Second request stays open until close() cancels & withdraws it.
    bridge.hear("worker-1", makeTurnItem("req-close"));
    bridge.hear("worker-1", makeRuntimeRequest("req-close"));
    await new Promise<void>((r) => {
      setTimeout(r, 25);
    });
    await bridge.close();
    expect(responses.at(-1)).toEqual({
      decision: "cancel",
      requestId: "req-close",
      threadId: "worker-1",
    });
    expect(withdrawals.length).toBe(1);
  });

  test("native turns skip owner-card posting while still tracking acceptForSession", async () => {
    let submittedCount = 0;
    const bridge = createT3ApprovalBridge({
      client: {
        respondRuntimeRequest: () => Promise.resolve(),
      },
      deps: {
        submitCard: (() => {
          submittedCount++;
          return Promise.resolve({ id: "dec_never" });
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      native: true,
      source: "worker",
    });

    bridge.hear("native-1", makeRuntimeRequest("req-n1"));
    bridge.hear(
      "native-1",
      makeRuntimeRequest("req-n1", {
        decision: "acceptForSession",
        status: "resolved",
      })
    );
    await new Promise<void>((r) => {
      setTimeout(r, 20);
    });
    expect(submittedCount).toBe(0);
    expect([...bridge.usedSessionApproval()]).toEqual(["native-1"]);
    await bridge.close();
  });

  test("waits briefly for out-of-order approval_request detail before posting card", async () => {
    const submitted: Record<string, unknown>[] = [];
    const bridge = createT3ApprovalBridge({
      client: { respondRuntimeRequest: () => Promise.resolve() },
      deps: {
        pollMs: 10,
        readCard: () => undefined,
        submitCard: ((_asker: string, req: Record<string, unknown>) => {
          if (!("withdraw" in req)) submitted.push(req);
          return Promise.resolve({ id: "dec_ooo_1" });
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "ask_life",
    });

    // runtime-request.updated arrives BEFORE turn-item.updated.
    bridge.hear("life-main-1", makeRuntimeRequest("req-ooo"));
    setTimeout(() => {
      bridge.hear(
        "life-main-1",
        makeTurnItem("req-ooo", { prompt: "git push origin main" })
      );
    }, 20);

    await waitFor(() => submitted.length === 1);
    expect(submitted[0]?.question).toBe("Allow command?");
    expect(String(submitted[0]?.context)).toContain("git push origin main");
    await bridge.close();
  });

  test("withdraws card created while close() was already running", async () => {
    const withdrawals: string[] = [];
    let releaseSubmit!: () => void;
    const submitStarted = new Promise<void>((r) => {
      releaseSubmit = r;
    });
    let allowResolve!: () => void;
    const submitGate = new Promise<void>((r) => {
      allowResolve = r;
    });

    const bridge = createT3ApprovalBridge({
      client: { respondRuntimeRequest: () => Promise.resolve() },
      deps: {
        pollMs: 10,
        readCard: () => undefined,
        submitCard: (async (_asker: string, req: Record<string, unknown>) => {
          if ("withdraw" in req) {
            withdrawals.push(String(req.withdraw));
            return { id: String(req.withdraw) };
          }
          releaseSubmit();
          await submitGate;
          return { id: "dec_race_1" };
        }) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "worker",
    });

    bridge.hear("worker-1", makeTurnItem("req-race"));
    bridge.hear("worker-1", makeRuntimeRequest("req-race"));
    await submitStarted;

    const closing = bridge.close();
    allowResolve();
    await closing;

    expect(withdrawals).toEqual(["dec_race_1"]);
  });

  test("ignores historical resolved acceptForSession requests replayed in snapshot", async () => {
    const bridge = createT3ApprovalBridge({
      client: { respondRuntimeRequest: () => Promise.resolve() },
      deps: {
        submitCard: (() =>
          Promise.resolve({ id: "dec_unused" })) as unknown as Parameters<
          typeof createT3ApprovalBridge
        >[0]["deps"] extends { submitCard?: infer S }
          ? S
          : never,
      },
      source: "ask_life",
    });

    bridge.hear("life-main-1", {
      kind: "snapshot",
      projection: {
        messages: [],
        providerThreads: [],
        providerTurns: [],
        runs: [],
        runtimeRequests: [
          {
            decision: "acceptForSession",
            id: "req-old",
            kind: "approval",
            status: "resolved",
          },
        ],
        turnItems: [],
      },
      sequence: 1,
    });

    expect(bridge.usedSessionApproval().size).toBe(0);
    await bridge.close();
  });
});
