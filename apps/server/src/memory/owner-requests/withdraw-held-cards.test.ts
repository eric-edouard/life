import { describe, expect, it, setSystemTime } from "bun:test";
import { rm } from "node:fs/promises";

import { DAY, HOUR, MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import { seedMatterEvents } from "../../test-data/test-matters";
import { cursorAt } from "../asks/draft";
import { readMatterById } from "../matters/matter-index-reads";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../needs-owner/answered-himself";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { MATTER_LOG } from "../store/memory-paths";
import { BAD_MOMENT, FACE_ID_INLINE } from "./owner-request-delivery";
import { recordDelivered } from "./record-delivered";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

const NOW = new Date("2026-12-13T09:00:00.000Z");
const later = (ms: number): Date => new Date(NOW.getTime() + ms);
const AGENT_A = "agt_0123456789aa";
const AGENT_B = "agt_0123456789bb";
const CHAT_ID = "15500011122@s.whatsapp.net";
const MATTER_ID = "matter_00000000a001";
const HOLD_HOURS = 3;
const REPLY_DELAY_MIN = 5;
const BEFORE_ASK_MIN = -20;

const DRAFT = {
  channel: "whatsapp",
  styleDigest: "none",
  text: "Can you confirm the delivery window?",
  to: "Kit",
};

const MAIL_DRAFT = {
  channel: "gmail",
  from: "owner@example.test",
  styleDigest: "none",
  subject: "Boiler delivery",
  text: "Thursday works.",
  to: "kit@example.test",
};

const readChat = (): Promise<{
  channel: string;
  chat: string;
  styleDigest: string;
  text: string;
  to: string;
}> => Promise.resolve({ ...DRAFT, chat: CHAT_ID, to: "Kit Moreau" });

const readMailDraft = (): Promise<
  typeof MAIL_DRAFT & {
    recent: {
      at: string;
      sender: { kind: "person"; name: string; ref: string };
      text: string;
    }[];
  }
> =>
  Promise.resolve({
    ...MAIL_DRAFT,
    recent: [
      {
        at: later(BEFORE_ASK_MIN * MIN).toISOString(),
        sender: {
          kind: "person" as const,
          name: "Kit Moreau",
          ref: "person:kit-moreau",
        },
        text: "Which day works?",
      },
    ],
  });

const stateOf = (id: string, at: Date = NOW): string | undefined =>
  agentQuestionsNow(at, { includeOwnerComposedMessages: true }).find(
    (d) => d.id === id
  )?.state;

const withCleanRequests = async (run: () => Promise<void>): Promise<void> => {
  setSystemTime(NOW);
  await rm(OWNER_REQUESTS, { force: true });
  await rm(MATTER_LOG, { force: true });
  try {
    await run();
  } finally {
    setSystemTime();
    await rm(OWNER_REQUESTS, { force: true });
    await rm(MATTER_LOG, { force: true });
  }
};

const seedBoilerMatter = (): void => {
  seedMatterEvents([
    {
      at: NOW.toISOString(),
      goal: "Confirm boiler delivery",
      id: MATTER_ID,
      matterKey: MATTER_ID,
      primary: { at: NOW.toISOString(), ref: "msg:whatsapp|a001" },
      title: "Boiler delivery",
    },
  ]);
};

const holdCard = (id: string, rule = BAD_MOMENT): void => {
  recordDelivered(
    id,
    {
      rules: [rule],
      until: later(HOLD_HOURS * HOUR).toISOString(),
      verdict: "hold",
    },
    NOW
  );
};

const createHeldCard = async (
  over: Record<string, unknown> = {}
): Promise<string> => {
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: AGENT_A,
      ask: "Confirm the delivery slot",
      context: "Synthetic test context.",
      deadline: later(2 * DAY).toISOString(),
      onSilence: "wait",
      options: [
        { id: "yes", label: "Yes" },
        { id: "wait", label: "Wait" },
      ],
      question: "Confirm the delivery slot?",
      title: "Delivery slot",
      ...over,
    },
    NOW,
    readChat
  );
  holdCard(id);
  return id;
};

const createHeldMailCard = async (): Promise<string> => {
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: AGENT_A,
      ask: "Reply to Kit",
      context: "Synthetic.",
      deadline: later(2 * DAY).toISOString(),
      draft: MAIL_DRAFT,
      onSilence: "wait",
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Send reply to Kit?",
      title: "Reply to Kit",
    },
    NOW,
    readMailDraft
  );
  holdCard(id);
  return id;
};

describe("agent held-card withdrawal (babysit-2026-12-13-withdraw-held-cards)", () => {
  it("allows owning agent to withdraw held cards while refusing other agents and hidden answers", async () => {
    await withCleanRequests(async () => {
      const id = await createHeldCard();
      expect(stateOf(id)).toBe("open");
      await expect(
        submitOwnerRequest(
          "agent_service",
          { agent: AGENT_B, why: "not mine", withdraw: id },
          NOW
        )
      ).rejects.toThrow("another agent");
      // Hidden (an inline Face ID check's hold), it takes no answer.
      holdCard(id, FACE_ID_INLINE);
      await expect(
        answerSubmittedRequest(id, ["yes"], undefined, { now: NOW })
      ).rejects.toThrow("is held");
      await submitOwnerRequest(
        "agent_service",
        { agent: AGENT_A, why: "obsolete while held", withdraw: id },
        NOW
      );
      expect(stateOf(id)).toBe("withdrawn");
      expect(stateOf(id, later((HOLD_HOURS + 1) * HOUR))).toBe("withdrawn");
    });
  });
});

describe("owner held-card and sent_back withdrawal (babysit-2026-12-13-withdraw-held-cards)", () => {
  it("allows owner withdrawal of held cards while still refusing withdrawal of sent_back cards", async () => {
    await withCleanRequests(async () => {
      const ownerHeld = await createHeldCard({ question: "Second held ask?" });
      await submitOwnerRequest(
        OWNER_ASKER,
        { why: "owner cancelled", withdraw: ownerHeld },
        NOW
      );
      expect(stateOf(ownerHeld)).toBe("withdrawn");
      const sentBack = await createHeldCard({ question: "Needs revision?" });
      recordDelivered(
        sentBack,
        { note: "Add details", verdict: "send_back" },
        NOW
      );
      await expect(
        submitOwnerRequest(
          "agent_service",
          { agent: AGENT_A, why: "withdraw sent back", withdraw: sentBack },
          NOW
        )
      ).rejects.toThrow("is sent_back");
    });
  });
});

describe("answered-himself held chat withdrawal (babysit-2026-12-13-withdraw-held-cards)", () => {
  it("withdraws a held chat draft when the owner replies himself, takes its matter, and stays withdrawn", async () => {
    await withCleanRequests(async () => {
      seedBoilerMatter();
      const id = await createHeldCard({
        draft: DRAFT,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        subject: MATTER_ID,
      });
      const hisReply: SourceEvent = {
        at: later(REPLY_DELAY_MIN * MIN).toISOString(),
        chat: CHAT_ID,
        fromMe: true,
        id: "wa-owner-1",
        sender: "me",
        source: "whatsapp",
        text: "Thursday morning works.",
      };
      const checkAt = later((REPLY_DELAY_MIN + 1) * MIN);
      expect(
        await withdrawDraftsAnsweredInChat(
          checkAt,
          () => [[hisReply]],
          () => []
        )
      ).toStrictEqual([id]);
      expect(stateOf(id, checkAt)).toBe("withdrawn");
      expect(stateOf(id, later((HOLD_HOURS + 1) * HOUR))).toBe("withdrawn");
      expect(readMatterById(MATTER_ID)?.control).toBe("owner");
      expect(
        await withdrawDraftsAnsweredInChat(
          later((REPLY_DELAY_MIN + 2) * MIN),
          () => [[hisReply]],
          () => []
        )
      ).toStrictEqual([]);
    });
  });
});

describe("answered-himself held mail withdrawal (babysit-2026-12-13-withdraw-held-cards)", () => {
  it("withdraws a held mail draft when the owner sends an answering email", async () => {
    await withCleanRequests(async () => {
      const id = await createHeldMailCard();
      const checkAt = later((REPLY_DELAY_MIN + 1) * MIN);
      expect(
        await withdrawDraftsAnsweredInChat(
          checkAt,
          () => [],
          () => [
            {
              at: later(REPLY_DELAY_MIN * MIN).toISOString(),
              id: "mail-1",
              source: "mail",
              subject: "Re: Boiler delivery",
            },
          ]
        )
      ).toStrictEqual([id]);
      expect(stateOf(id, checkAt)).toBe("withdrawn");
    });
  });
});

describe("typed send preempts held chat draft (babysit-2026-12-13-withdraw-held-cards)", () => {
  it("withdraws a held draft in the same chat when the owner sends a typed message there", async () => {
    await withCleanRequests(async () => {
      seedBoilerMatter();
      const heldId = await createHeldCard({
        draft: DRAFT,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
        subject: MATTER_ID,
      });
      const sendAt = later(REPLY_DELAY_MIN * MIN);
      const { id: typedId } = await submitOwnerRequest(
        OWNER_ASKER,
        {
          context: "Owner typed message.",
          deadline: later(2 * DAY).toISOString(),
          draft: { ...DRAFT, text: "I will come Thursday." },
          onSilence: "cancel",
          options: [
            { id: "send", label: "Send", outgoing: true },
            { id: "cancel", label: "Cancel" },
          ],
          question: "Send message?",
          title: "Message to Kit",
        },
        sendAt,
        readChat,
        { seenUpTo: cursorAt(NOW.toISOString()), typed: true }
      );
      // A send that went: one that ended `not sent:` withdraws nothing.
      await answerSubmittedRequest(typedId, ["send"], undefined, {
        deliver: () => Promise.resolve(["whatsapp:sent-1"]),
        now: sendAt,
        via: "connector",
      });
      expect(stateOf(heldId, sendAt)).toBe("withdrawn");
      expect(readMatterById(MATTER_ID)?.control).toBe("owner");
    });
  });
});
