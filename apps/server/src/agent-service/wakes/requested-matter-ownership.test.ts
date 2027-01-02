import { describe, expect, it, onTestFinished } from "bun:test";
import { rm } from "node:fs/promises";

import {
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import { requestedWakeOf } from "../../agent-service-reads/requested-work";
import { toldOnMatterOf } from "../../agent-service-reads/thread-activity-reads";
import { HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { tellAssignment } from "../assignments/assignment-writes";
import { openEntry } from "../main-session/thread-entries";
import { pollAnswers } from "../owner-requests/answer-poll";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { holding, MATTER } from "../test-support/held-matter";
import type { Fixture } from "../test-support/requested-controls-fixture";
import {
  activate,
  enable,
  finishTurn,
  moveToSecond,
  restart,
  SECOND_MATTER,
} from "../test-support/requested-controls-fixture";
import {
  advance,
  ahead,
  on,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

const pendingCard = async (
  agent: string,
  assignmentId?: string
): Promise<string> => {
  const draft = {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  };
  const { id } = await submitOwnerRequest(
    AGENT_SERVICE_ID,
    {
      agent,
      ask: "Choose a time",
      context: "Confirm today's climb.",
      deadline: ahead(HOUR),
      draft,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this?",
      recommended: "send",
      title: "Reply to the group",
    },
    undefined,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: `${agent}@g.us`,
        text: draft.text,
        to: draft.to,
      }),
    typeof assignmentId === "string" && assignmentId !== ""
      ? {
          claim: (_on, _matter, _id, _merging, write) =>
            write({ assignment: assignmentId }),
        }
      : undefined
  );
  return id;
};

const prepareCard = async (): Promise<{
  t: Awaited<ReturnType<typeof holding>>;
  card: string;
}> => {
  const t = await holding();
  const card = await pendingCard(t.old, t.assignment);
  await pollAnswers(t.agentService);
  enable();
  return { t, card };
};

const answerBeforeSwitch = async (
  t: Fixture,
  card: string,
  when: string
): Promise<void> => {
  if (when === "delayed" || when === "queued") {
    await answerSubmittedRequest(card, ["skip"]);
  }
  if (when === "queued") {
    advance(MIN);
    await pollAnswers(t.agentService);
  }
};

const cardAfterSwitch = async (
  when: string
): Promise<{ t: Awaited<ReturnType<typeof holding>>; card: string }> => {
  const { t, card } = await prepareCard();
  await answerBeforeSwitch(t, card, when);
  await moveToSecond(t, t.old);
  if (when === "revision") {
    await askRevision(card, "Change the meeting time");
  } else if (when === "after") {
    await answerSubmittedRequest(card, ["skip"]);
  }
  advance(MIN);
  await pollAnswers(t.agentService);
  return { t, card };
};

const redraft = (t: Fixture, agent: string, words: string): void => {
  const entry = openEntry(t.agentService.db, { words });
  tellAssignment(t.agentService, on(t.agentService, agent).id, words, {
    entry,
    kind: "redraft",
    ref: `draft-${agent}-${entry}`,
  });
};

const resumedDraft = async (): Promise<Awaited<ReturnType<typeof holding>>> => {
  const t = await holding();
  enable();
  redraft(t, t.old, "Replace the boiler");
  await moveToSecond(t, t.old);
  redraft(t, t.old, "Order the tiles");
  await restart(t);
  await finishTurn(t, t.old);
  advance(HOUR);
  await restart(t);
  return t;
};

describe("requested-work-restart matter ownership", () => {
  it.each(["queued", "delayed", "after", "revision"])(
    "keeps a %s card response on its original matter",
    async (when) => {
      const { t, card } = await cardAfterSwitch(when);
      const { db } = t.agentService;
      const old = assignmentOf(db, t.assignment);
      const current = on(t.agentService, t.old);
      expect(current.matter_id).toBe(SECOND_MATTER.id);
      expect(old?.matter_id).toBe(MATTER.id);
      expect(
        old &&
          requestedWakeOf(db, old)
            .events.map((e) => e.payload)
            .join("")
      ).toContain(card);
      expect(
        requestedWakeOf(db, current)
          .events.map((e) => e.payload)
          .join("")
      ).not.toContain(card);
      await restart(t);
      expect(openTurn(t.agentService.db, t.old)?.assignment_id).toBe(
        t.assignment
      );
    }
  );
  it("binds redraft instructions in both matter conversation and resumed context", async () => {
    await withBook(
      [toDo("obs_00000000a079", "Order supplies")],
      SECOND_MATTER,
      async () => {
        const t = await resumedDraft();
        const { db } = t.agentService;
        expect(toldOnMatterOf(db, MATTER.id).map((x) => x.words)).toStrictEqual(
          ["Replace the boiler"]
        );
        expect(
          toldOnMatterOf(db, SECOND_MATTER.id).map((x) => x.words)
        ).toStrictEqual(["Order the tiles"]);
        expect(t.fake.said.at(-1)?.message).toContain("Order the tiles");
        expect(t.fake.said.at(-1)?.message).not.toContain("Replace the boiler");
      }
    );
  });
});

describe("delayed Matter card delivery across activation", () => {
  for (const kind of ["answer", "revision"]) {
    it.each(["pending", "historical"])(
      `polls a delayed ${kind} before claiming a worker (%s)`,
      async (period) => {
        const isPending = period === "pending";
        const t = await holding();
        await t.waiting();
        const card = await pendingCard(t.old, t.assignment);
        const { db } = t.agentService;
        await pollAnswers(t.agentService);
        advance(MIN);
        if (isPending) {
          enable();
        }
        await (kind === "answer"
          ? answerSubmittedRequest(card, ["skip"])
          : askRevision(card, "Move the meeting"));
        closeOpenAssignment(db, t.assignment, {
          outcome: "Waiting for a reply",
        });
        if (!isPending) {
          enable();
        }
        advance(MIN);
        activate();
        const before = t.fake.said.length;
        await pollAnswers(t.agentService);
        await wakeDue(t.agentService);
        await pollAnswers(t.agentService);
        await wakeDue(t.agentService);
        expect(Boolean(openAssignmentOfMatter(db, MATTER.id))).toBe(isPending);
        expect(t.fake.said.length - before).toBe(isPending ? 1 : 0);
      }
    );
  }
});

describe("closed Matter card answers", () => {
  it("does not claim a worker assignment for a card whose matter is already closed", async () => {
    const t = await holding();
    await t.waiting();
    const card = await pendingCard(t.old, t.assignment);
    const { db } = t.agentService;
    await pollAnswers(t.agentService);
    advance(MIN);
    enable();
    const closedAt = ahead(0);
    onTestFinished(async () => {
      await rm(MATTER_LOG, { force: true });
    });
    appendMatterEvent({
      at: closedAt,
      by: "owner",
      goal: "Fix the boiler",
      kind: "opened",
      matterId: MATTER.id,
      origin: "ask",
      people: [],
      primary: { at: closedAt, ref: `msg:whatsapp|${MATTER.id}` },
      projects: [],
    });
    appendMatterEvent({
      at: closedAt,
      by: "owner",
      ending: "done",
      kind: "closed",
      matterId: MATTER.id,
      refs: [],
    });
    await answerSubmittedRequest(card, ["skip"]);
    closeOpenAssignment(db, t.assignment, { outcome: "Finished compute" });
    advance(MIN);
    const before = t.fake.said.length;
    await pollAnswers(t.agentService);
    await wakeDue(t.agentService);
    expect(openAssignmentOfMatter(db, MATTER.id)).toBeNull();
    expect(t.fake.said.length - before).toBe(0);
  });
});
