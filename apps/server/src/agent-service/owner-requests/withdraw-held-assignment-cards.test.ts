import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { rm } from "node:fs/promises";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { seedMatterEvents } from "../../test-data/test-matters";
import { openAssignment, register } from "../assignments/assignment-writes";
import { seeding, setup } from "../test-support/test-agent-service";
import {
  submitAgentRequest,
  withdrawOpenRequests,
  withdrawOrphanedRequests,
} from "./owner-request-asks";

const NOW = new Date("2026-12-13T09:00:00.000Z");
const HOLD_HOURS = 3;

const stateOf = (id: string, at: Date): string | undefined =>
  agentQuestionsNow(at).find((d) => d.id === id)?.state;

const holdAt = (cardId: string, at: Date): void => {
  recordDelivered(
    cardId,
    {
      rules: ["bad moment"],
      until: new Date(at.getTime() + HOLD_HOURS * HOUR).toISOString(),
      verdict: "hold",
    },
    at
  );
};

const setupHeldAssignment = async (
  matter: string,
  question: string
): Promise<{
  agentService: ReturnType<typeof setup>["agentService"];
  cardId: string;
  row: AssignmentRow;
}> => {
  const { agentService } = setup();
  setSystemTime(NOW);
  seedMatterEvents([
    {
      at: NOW.toISOString(),
      goal: "Synthetic goal",
      id: matter,
      matterKey: matter,
      primary: { at: NOW.toISOString(), ref: `msg:whatsapp|${matter}` },
      title: "Synthetic matter",
    },
  ]);
  const worker = register(agentService, {
    brief: "Test worker",
    runtime: "fake",
  });
  const row = assignmentOf(
    agentService.db,
    openAssignment(agentService, worker, { matter, openedBy: "owner" })
  );
  if (!row) {
    throw new Error("assignment missing");
  }
  const { id: cardId } = await submitAgentRequest(agentService, row, {
    ask: question,
    context: "Synthetic assignment card.",
    deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Yes" },
      { id: "wait", label: "Wait" },
    ],
    question,
    push: "none",
    recommended: "yes",
    title: "Synthetic ask",
  });
  holdAt(cardId, NOW);
  return { agentService, cardId, row };
};

describe("assignment held-card withdrawal (babysit-2026-12-13-withdraw-held-cards)", () => {
  // Its seeded matters and cards would otherwise reach later files' open-request reads as "your move" items.
  afterEach(async () => {
    await rm(OWNER_REQUESTS, { force: true });
    await rm(MATTER_LOG, { force: true });
  });

  it("withdraws held cards on withdrawOpenRequests and agent submitAgentRequest withdraw", async () => {
    setSystemTime(NOW);
    try {
      const first = await setupHeldAssignment(
        "matter_00000000c001",
        "First held?"
      );
      expect(stateOf(first.cardId, NOW)).toBe("open");
      await withdrawOpenRequests(
        first.agentService.db,
        first.row,
        "assignment closed"
      );
      expect(stateOf(first.cardId, NOW)).toBe("withdrawn");

      const second = await setupHeldAssignment(
        "matter_00000000c003",
        "Agent withdraw?"
      );
      await submitAgentRequest(second.agentService, second.row, {
        why: "no longer needed",
        withdraw: second.cardId,
      });
      expect(stateOf(second.cardId, NOW)).toBe("withdrawn");
    } finally {
      setSystemTime();
    }
  });

  it("keeps a Matter card whose push is held when its assignment is closed: it is in the open requests like a delivered one", async () => {
    setSystemTime(NOW);
    try {
      const { agentService, cardId, row } = await setupHeldAssignment(
        "matter_00000000c002",
        "Second held?"
      );
      expect(stateOf(cardId, NOW)).toBe("open");
      seeding(agentService.db).run(
        "update assignment set closed_at = ? where id = ?",
        [NOW.toISOString(), row.id]
      );
      const reached = await withdrawOrphanedRequests(agentService.db);
      expect(reached).not.toContain(cardId);
      expect(stateOf(cardId, NOW)).toBe("open");
    } finally {
      setSystemTime();
    }
  });

  it("refuses agent withdraw on a hand-edited card inside the owner-requests turn", async () => {
    setSystemTime(NOW);
    try {
      const { agentService } = setup();
      setSystemTime(NOW);
      const matter = "matter_00000000c004";
      seedMatterEvents([
        {
          at: NOW.toISOString(),
          goal: "Synthetic goal",
          id: matter,
          matterKey: matter,
          primary: { at: NOW.toISOString(), ref: `msg:whatsapp|${matter}` },
          title: "Synthetic matter",
        },
      ]);
      const worker = register(agentService, {
        brief: "Test worker",
        runtime: "fake",
      });
      const row = assignmentOf(
        agentService.db,
        openAssignment(agentService, worker, { matter, openedBy: "owner" })
      );
      if (!row) {
        throw new Error("assignment missing");
      }
      const { id: cardId } = await submitOwnerRequest(
        AGENT_SERVICE_ID,
        {
          agent: worker,
          context: "Synthetic draft card.",
          deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
          draft: {
            channel: "whatsapp",
            styleDigest: "none",
            text: "Original agent draft",
            to: "Test Ana",
          },
          onSilence: "wait",
          options: [
            { id: "send", label: "Send", outgoing: true },
            { id: "wait", label: "Wait" },
          ],
          push: "none",
          question: "Send this?",
          title: "Synthetic draft",
        },
        NOW,
        () =>
          Promise.resolve({
            channel: "whatsapp",
            chat: "120363@g.us",
            styleDigest: "none",
            text: "Original agent draft",
            to: "Test Ana",
          }),
        {
          assignment: row.id,
          claim: (_subject, _matter, _id, _replacing, write) =>
            write({ assignment: row.id }),
        }
      );
      await editDraftByHand(
        cardId,
        { bubbles: [{ i: 0, text: "Owner edited draft" }] },
        NOW
      );
      await expect(
        submitAgentRequest(agentService, row, {
          why: "no longer needed",
          withdraw: cardId,
        })
      ).rejects.toThrow("own edits or a pending change request");
      expect(stateOf(cardId, NOW)).toBe("open");
    } finally {
      setSystemTime();
    }
  });
});
