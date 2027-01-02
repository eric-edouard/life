import { clock, MIN } from "../../../core/clock";
import { LIFE_ASKER } from "../../../core/life-names";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { submitOwnerRequest } from "../../../memory/needs-owner/submit-owner-request";
import type {
  RuntimeApproval,
  SubmittedRequestForOwner,
} from "../../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../../memory/owner-requests/submitted-request-state";
import type { T3Client } from "./t3-client";
import type {
  T3RuntimeRequest,
  T3RuntimeRequestDecision,
  T3StreamItem,
  T3TurnItem,
} from "./t3-wire";
import {
  T3RuntimeRequest as RuntimeRequestRow,
  T3TurnItem as TurnItemRow,
  t3RowsOf,
} from "./t3-wire";

type StoredApprovalCard = Pick<
  Omit<SubmittedRequestForOwner, "state">,
  "answer" | "withdrawn"
>;

// Bridges T3 `approval_request` events (`agentAccess: "ask"`) to Life owner request cards and back to
// `runtime-request.respond`. Never string-matches `prompt` to auto-accept: Life's own host-armed MCP servers are
// exempted inside embedded T3 (patch 0023), so every approval request reaching this bridge fails closed to owner
// approval. Holds no DB or memory lock across the owner wait.

export const APPROVAL_TIMEOUT_MS = 15 * MIN;
const DEFAULT_POLL_MS = 500;
const DETAIL_WAIT_MS = 150;

interface ApprovalDetail {
  appName?: string;
  prompt?: string;
  reason?: string;
  requestKind?: RuntimeApproval["requestKind"];
}

export interface T3ApprovalBridgeDeps {
  now?: () => Date;
  pollMs?: number;
  readCard?: (id: string) => StoredApprovalCard | undefined;
  submitCard?: (
    asker: string,
    request: Record<string, unknown>,
    now?: Date,
    scope?: undefined,
    held?: { assignment?: string; runtimeApproval?: RuntimeApproval }
  ) => Promise<{ id: string }>;
  timeoutMs?: number;
}

export interface T3ApprovalBridgeOptions {
  assignmentId?: string;
  client: Pick<T3Client, "respondRuntimeRequest">;
  deps?: T3ApprovalBridgeDeps;
  matterId?: string;
  /** True on native T3 desktop turns: skip owner-card posting (T3 desktop handles its own UI), still track acceptForSession. */
  native?: boolean;
  source: "ask_life" | "worker";
  turnId?: number;
}

export interface T3ApprovalBridge {
  /** Stops all active waits, cancels pending T3 requests, and withdraws still-open cards. */
  close: () => Promise<void>;
  /** Feeds one stream item from `threadId` (root or delegated child) into the bridge. */
  hear: (threadId: string, item: T3StreamItem | { kind: "ended" }) => void;
  /** Every threadId (root or child) that received `acceptForSession` during this turn. */
  usedSessionApproval: () => ReadonlySet<string>;
}

const titleForKind = (kind?: RuntimeApproval["requestKind"]): string => {
  switch (kind) {
    case "command":
      return "Allow command?";
    case "file-change":
      return "Allow file change?";
    case "file-read":
      return "Allow file access?";
    case "mcp-elicitation":
    case "permission":
      return "Allow app action?";
    case undefined:
      return "Allow action?";
  }
};

const contextOf = (detail: ApprovalDetail): string => {
  const parts: string[] = [];
  if (detail.appName !== undefined && detail.appName !== "") {
    parts.push(`App: ${detail.appName}`);
  }
  if (detail.prompt !== undefined && detail.prompt !== "") {
    parts.push(detail.prompt);
  }
  if (detail.reason !== undefined && detail.reason !== "") {
    parts.push(`Reason: ${detail.reason}`);
  }
  return parts.length > 0
    ? parts.join("\n\n")
    : "An agent requested approval to perform an action on your computer.";
};

const decisionFromAnswer = (
  card: StoredApprovalCard
): T3RuntimeRequestDecision | undefined => {
  const picked = card.answer?.options[0];
  if (picked === "allow") return "accept";
  if (picked === "allow_task") return "acceptForSession";
  if (picked === "deny") return "decline";
  return undefined;
};

export function createT3ApprovalBridge(
  opts: T3ApprovalBridgeOptions
): T3ApprovalBridge {
  const now = opts.deps?.now ?? clock;
  const pollMs = opts.deps?.pollMs ?? DEFAULT_POLL_MS;
  const timeoutMs = opts.deps?.timeoutMs ?? APPROVAL_TIMEOUT_MS;
  const readCard = opts.deps?.readCard ?? ((id) => readAll().get(id));
  const submitCard: NonNullable<T3ApprovalBridgeDeps["submitCard"]> =
    opts.deps?.submitCard ??
    ((asker, request, at, scope, held) =>
      submitOwnerRequest(asker, request, at, scope, held));

  const detailsByRequestId = new Map<string, ApprovalDetail>();
  const detailWaiters = new Map<string, () => void>();
  const sessionApprovedThreads = new Set<string>();
  const activeWaits = new Map<
    string,
    {
      abort: AbortController;
      cardId?: string;
      done: () => Promise<void>;
      requestId: string;
      settled: boolean;
      threadId: string;
    }
  >();
  let isClosed = false;

  const keyOf = (threadId: string, requestId: string) =>
    `${threadId}\u0000${requestId}`;

  const respondSafe = async (
    threadId: string,
    requestId: string,
    decision: T3RuntimeRequestDecision
  ) => {
    try {
      await opts.client.respondRuntimeRequest?.(threadId, requestId, decision);
    } catch (error) {
      log("agent-service.runtime", {
        decision,
        requestId,
        runtime: "t3",
        threadId,
        what: "t3.approval_respond_failed",
        ...errorOf(error),
      });
    }
  };

  const recordDetail = (item: T3TurnItem) => {
    if (
      item.type !== "approval_request" ||
      item.requestId === null ||
      item.requestId === undefined ||
      item.requestId === ""
    )
      return;
    detailsByRequestId.set(item.requestId, {
      ...(item.appName !== null &&
      item.appName !== undefined &&
      item.appName !== ""
        ? { appName: item.appName }
        : {}),
      ...(item.prompt !== null &&
      item.prompt !== undefined &&
      item.prompt !== ""
        ? { prompt: item.prompt }
        : {}),
      ...(item.reason !== null &&
      item.reason !== undefined &&
      item.reason !== ""
        ? { reason: item.reason }
        : {}),
      ...(item.requestKind !== null && item.requestKind !== undefined
        ? { requestKind: item.requestKind }
        : {}),
    });
    const wake = detailWaiters.get(item.requestId);
    if (wake) {
      detailWaiters.delete(item.requestId);
      wake();
    }
  };

  const waitForDetail = (requestId: string, signal: AbortSignal) => {
    if (detailsByRequestId.has(requestId) || signal.aborted) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        detailWaiters.delete(requestId);
        resolve();
      };
      const timer = setTimeout(done, DETAIL_WAIT_MS);
      detailWaiters.set(requestId, done);
      signal.addEventListener("abort", done, { once: true });
    });
  };

  const startApprovalWait = (threadId: string, req: T3RuntimeRequest) => {
    if (req.decision === "acceptForSession") {
      sessionApprovedThreads.add(threadId);
    }
    if (opts.native === true) return;
    if (req.kind !== "approval") return;
    const key = keyOf(threadId, req.id);
    if (req.status !== "pending") {
      const existing = activeWaits.get(key);
      if (existing && !existing.settled) {
        existing.settled = true;
        existing.abort.abort();
        if (existing.cardId !== undefined) {
          void submitCard(
            LIFE_ASKER,
            { why: "Resolved outside Life.", withdraw: existing.cardId },
            now()
          ).catch((error: unknown) => {
            log("agent-service.runtime", {
              cardId: existing.cardId,
              runtime: "t3",
              what: "t3.approval_withdraw_failed",
              ...errorOf(error),
            });
          });
        }
      }
      return;
    }
    if (isClosed || activeWaits.has(key)) return;

    const abort = new AbortController();
    const entry: {
      abort: AbortController;
      cardId?: string;
      done: () => Promise<void>;
      requestId: string;
      settled: boolean;
      threadId: string;
    } = {
      abort,
      done: () => donePromise,
      requestId: req.id,
      settled: false,
      threadId,
    };

    const runWait = async () => {
      try {
        await waitForDetail(req.id, abort.signal);
        if (entry.settled || abort.signal.aborted) {
          return;
        }
        const detail = detailsByRequestId.get(req.id) ?? {};
        const createdAt = now();
        const deadlineMs = createdAt.getTime() + timeoutMs;
        const runtimeApproval: RuntimeApproval = {
          ...(opts.assignmentId !== undefined && opts.assignmentId !== ""
            ? { assignmentId: opts.assignmentId }
            : {}),
          ...(opts.matterId !== undefined && opts.matterId !== ""
            ? { matterId: opts.matterId }
            : {}),
          requestId: req.id,
          ...(detail.requestKind !== undefined
            ? { requestKind: detail.requestKind }
            : {}),
          source: opts.source,
          threadId,
          ...(opts.turnId !== undefined ? { turnId: opts.turnId } : {}),
        };
        const title = titleForKind(detail.requestKind);
        const submitted = await submitCard(
          LIFE_ASKER,
          {
            context: contextOf(detail),
            deadline: new Date(deadlineMs).toISOString(),
            onSilence: "deny",
            options: [
              { id: "allow", label: "Allow" },
              { id: "allow_task", label: "For this task" },
              { id: "deny", label: "Not now" },
            ],
            push: "now",
            question: title,
            title,
          },
          createdAt,
          undefined,
          {
            assignment: opts.assignmentId,
            runtimeApproval,
          }
        );
        entry.cardId = submitted.id;
        const shouldStop = (): boolean => entry.settled || abort.signal.aborted;
        if (shouldStop()) {
          await submitCard(
            LIFE_ASKER,
            { why: "Task stopped.", withdraw: submitted.id },
            now()
          ).catch((error: unknown) => {
            log("agent-service.runtime", {
              cardId: submitted.id,
              runtime: "t3",
              what: "t3.approval_withdraw_failed",
              ...errorOf(error),
            });
          });
          return;
        }

        while (!shouldStop()) {
          const card = readCard(submitted.id);
          if (card) {
            const decision = decisionFromAnswer(card);
            if (decision !== undefined) {
              entry.settled = true;
              if (decision === "acceptForSession") {
                sessionApprovedThreads.add(threadId);
              }
              await respondSafe(threadId, req.id, decision);
              return;
            }
            if (card.withdrawn !== undefined) {
              entry.settled = true;
              await respondSafe(threadId, req.id, "cancel");
              return;
            }
          }
          if (now().getTime() >= deadlineMs) {
            entry.settled = true;
            await respondSafe(threadId, req.id, "cancel");
            return;
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, pollMs);
            abort.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          });
        }
      } catch (error) {
        log("agent-service.runtime", {
          requestId: req.id,
          runtime: "t3",
          threadId,
          what: "t3.approval_bridge_failed",
          ...errorOf(error),
        });
        if (!entry.settled) {
          entry.settled = true;
          await respondSafe(threadId, req.id, "decline");
        }
      }
    };

    activeWaits.set(key, entry);
    const donePromise = runWait();
  };

  return {
    async close() {
      isClosed = true;
      const pending = [...activeWaits.values()];
      await Promise.all(
        pending.map(async (entry) => {
          if (entry.settled) return;
          entry.settled = true;
          entry.abort.abort();
          await respondSafe(entry.threadId, entry.requestId, "cancel");
          if (entry.cardId !== undefined && entry.cardId !== "") {
            await submitCard(
              LIFE_ASKER,
              { why: "Task stopped.", withdraw: entry.cardId },
              now()
            ).catch((error: unknown) => {
              log("agent-service.runtime", {
                cardId: entry.cardId,
                runtime: "t3",
                what: "t3.approval_withdraw_failed",
                ...errorOf(error),
              });
            });
          }
          await entry.done();
        })
      );
      activeWaits.clear();
    },
    hear(threadId, item) {
      if (item.kind === "snapshot") {
        for (const row of t3RowsOf(TurnItemRow, item.projection.turnItems)) {
          recordDetail(row);
        }
        for (const row of t3RowsOf(
          RuntimeRequestRow,
          item.projection.runtimeRequests ?? []
        )) {
          // Ignore historical already-resolved requests replayed in an initial thread snapshot.
          if (row.status === "pending") {
            startApprovalWait(threadId, row);
          }
        }
        return;
      }
      if (item.kind !== "event") return;
      if (item.event.type === "turn-item.updated") {
        recordDetail(item.event.payload);
      } else if (item.event.type === "runtime-request.updated") {
        startApprovalWait(threadId, item.event.payload);
      }
    },
    usedSessionApproval() {
      return sessionApprovedThreads;
    },
  };
}
