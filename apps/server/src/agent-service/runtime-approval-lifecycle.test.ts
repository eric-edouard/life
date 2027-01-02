import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RUNTIME_APPROVAL_CONTINUED,
  wakePolicyOf,
} from "../agent-service-reads/wake-policy";
import { LIFE_ASKER } from "../core/life-names";
import { localKey } from "../host/connector/local-key";
import { answerWithResult } from "../host/owner-requests/answer-result";
import {
  markRuntimeApprovalContinued,
  submitOwnerRequest,
} from "../memory/needs-owner/submit-owner-request";
import { readAll } from "../memory/owner-requests/submitted-request-state";
import { runtimeApprovalContinueFetch } from "./runtime-approval-continue";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore } from "./store/agent-service-writes";

describe("runtime approval lifecycle & continuation", () => {
  test("RUNTIME_APPROVAL_CONTINUED is registered as an immediate owner wake", () => {
    const policy = wakePolicyOf(RUNTIME_APPROVAL_CONTINUED);
    expect(policy.isAtOnce).toBe(true);
    expect(policy.isHisOwn).toBe(true);
  });

  test("late answer after deadline is refused, and markRuntimeApprovalContinued is idempotent", async () => {
    const t0 = new Date("2027-01-02T10:00:00.000Z");
    const deadline = new Date("2027-01-02T10:15:00.000Z");
    const afterDeadline = new Date("2027-01-02T10:20:00.000Z");

    const { id } = await submitOwnerRequest(
      LIFE_ASKER,
      {
        context: "rm -rf /tmp/test",
        deadline: deadline.toISOString(),
        onSilence: "deny",
        options: [
          { id: "allow", label: "Allow" },
          { id: "allow_task", label: "For this task" },
          { id: "deny", label: "Not now" },
        ],
        push: "now",
        question: "Allow command?",
        title: "Allow command?",
      },
      t0,
      undefined,
      {
        runtimeApproval: {
          requestId: "req-life-1",
          requestKind: "command",
          source: "worker",
          threadId: "worker-thread-1",
          turnId: 42,
        },
      }
    );

    // Before deadline: cannot continue yet.
    await expect(markRuntimeApprovalContinued(id, t0)).rejects.toThrow(
      /not expired/i
    );

    // After deadline: answering is refused.
    await expect(
      answerWithResult(
        id,
        { options: ["allow"] },
        {
          isHisPhone: true,
          reader: { kind: "owner" },
          report: () => undefined,
        }
      )
    ).rejects.toThrow(/expired/i);

    // After deadline: Continue task succeeds once, then reports alreadyContinued.
    const first = await markRuntimeApprovalContinued(id, afterDeadline);
    expect(first.alreadyContinued).toBe(false);
    expect(first.runtimeApproval.requestId).toBe("req-life-1");
    expect(readAll().get(id)?.continuedAt).toBe(afterDeadline.toISOString());

    const second = await markRuntimeApprovalContinued(id, afterDeadline);
    expect(second.alreadyContinued).toBe(true);
  });

  test("runtimeApprovalContinueFetch returns 400 (never 500) on unknown or non-approval card", async () => {
    const req = new Request(
      "http://127.0.0.1:47620/runtime-approval/continue",
      {
        body: JSON.stringify({ id: "dec_missing_card" }),
        headers: {
          authorization: `Bearer ${localKey()}`,
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    const stubService: AgentService = {
      db: openAgentServiceStore(
        join(
          mkdtempSync(join(tmpdir(), "life-runtime-approval-")),
          "agent-service.sqlite"
        )
      ),
      runtimes: {},
    };
    const res = await runtimeApprovalContinueFetch(stubService, req);
    expect(res.status).toBe(400);
  });
});
