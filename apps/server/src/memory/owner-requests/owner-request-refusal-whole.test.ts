import { describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";

import { HOUR, MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { WINDOWS } from "../../core/platform";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { askFieldsProblemOf } from "./owner-request-problems";

// 17 Dec 2026: "send me a test notification" took four calls, each refusal naming one mistake. A refusal names them all.
const NOW = new Date("2026-12-17T10:41:00.000Z");
const PAST = new Date(NOW.getTime() - MIN).toISOString();
const IN_TIME = new Date(NOW.getTime() + HOUR + HOUR).toISOString();
const OPTIONS = [
  { id: "ok", label: "Got it" },
  { id: "no", label: "Not now" },
];

const refusalOf = (
  request: Record<string, unknown>,
  held: Parameters<typeof submitOwnerRequest>[4] = {}
): Promise<string> =>
  submitOwnerRequest(OWNER_ASKER, request, NOW, undefined, held).then(
    (): string => "",
    (error: unknown): string =>
      error instanceof Error ? error.message : String(error)
  );

describe("a refused card", () => {
  test("missing its deadline and context is refused once, naming both", async () => {
    const why = await refusalOf({
      options: OPTIONS,
      question: "Did this notification reach you?",
      title: "Test notification",
    });
    expect(why).toStartWith("Not done:");
    expect(why).toContain("deadline");
    expect(why).toContain("`context` is required");
  });

  test("whose shape passes is refused once for every rule it breaks: deadline past, no ?, blank context", async () => {
    const why = await refusalOf({
      deadline: PAST,
      options: OPTIONS,
      question: "Did this notification reach you",
      title: "Test notification",
    });
    for (const part of [
      "the deadline must be in the future",
      "`question` must end in a ?",
      "`context` is required",
    ]) {
      expect(why).toContain(part);
    }
  });
});

// The review of 17 Dec 2026: options a shape error didn't reach were checked only on the next call.
describe("a card refused for its shape", () => {
  test("refused for its shape still names its options' problems", async () => {
    const why = await refusalOf({
      options: [
        { id: "ok", label: "Got it" },
        { id: "ok", label: "Not right now, thanks" },
      ],
      question: "Did this notification reach you?",
      title: "Test notification",
    });
    expect(why).toContain("deadline");
    expect(why).toContain("option ids repeat");
    expect(why).toContain("at most 14 characters");
  });

  test("names Life's own icons, his own words and the agent's controls among its options", async () => {
    const why = await refusalOf({
      options: [
        { icon: "send", id: "ok", label: "Got it" },
        { id: "tell", label: "Tell the agent" },
        { id: "stop", label: "Stop the agent" },
      ],
      question: "Did this notification reach you?",
      title: "Test notification",
    });
    for (const part of [
      "deadline",
      "the icons send",
      '"Tell the agent…"',
      "controls the agent",
    ]) {
      expect(why).toContain(part);
    }
  });

  test("with too many options is refused for it beside a shape error", async () => {
    const why = await refusalOf({
      options: ["a", "b", "c", "d"].map((id) => ({ id, label: id })),
      question: "Which one?",
      title: "Pick",
    });
    expect(why).toContain("at most 3 options");
    expect(why).toContain("deadline");
  });
});

describe("an agent's or a whole card", () => {
  test("of an agent names its missing `ask`, `push` and `recommended` beside the rest", async () => {
    const why = await refusalOf(
      {
        options: OPTIONS,
        question: "Did this notification reach you?",
        title: "Test",
      },
      { alsoRefuses: askFieldsProblemOf }
    );
    expect(why).toContain("a card writes `ask`, `push`, `recommended`");
    expect(why).toContain("`context` is required");
    expect(why).toContain("deadline");
  });

  test("with a draft may leave its context empty: the draft and its chat say it all", async () => {
    const why = await refusalOf({
      deadline: PAST,
      draft: { channel: "whatsapp", text: "See you there", to: "Mai" },
      options: [{ id: "send", label: "Send", outgoing: true }, OPTIONS[1]],
      question: "Send this to Mai?",
      title: "Lunch with Mai",
    });
    expect(why).toContain("the deadline must be in the future");
    expect(why).not.toContain("`context`");
  });

  test("is still asked once whole: nothing loosened, nothing added", async () => {
    const why = await refusalOf({
      context: "He asked for a test.",
      deadline: IN_TIME,
      options: OPTIONS,
      question: "Did this notification reach you?",
      title: "Test notification",
    });
    expect(why).toBe("");
  });
});

describe("actionable form errors and kept protections", () => {
  test("names exact offending option label, reserved id, Life icon and numbered list in one refusal alongside shape errors", async () => {
    const why = await refusalOf({
      context: "1. First step\n2. Second step\nSee matter_abcdef123456.",
      options: [
        { icon: "send", id: "discard", label: "Got it" },
        { id: "later-pick", label: "Not right now, thanks" },
      ],
      question: "Did this notification reach you",
      title: "Test notification",
    });
    for (const part of [
      "deadline",
      "`question` must end in a ?",
      "remove reserved option id(s) `discard`",
      'shorten "Not right now, thanks" (21 chars)',
      "omit `icon` (`send` on `discard`)",
      "numbered list in `context`",
      '"matter_abcdef123456" is Life\'s inside',
    ]) {
      expect(why).toContain(part);
    }
  });

  test("stale `revises` names the card that replaced it and never silently revises another card", async () => {
    const first = await submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "First version.",
        deadline: IN_TIME,
        options: OPTIONS,
        question: "Approve v1?",
        title: "First card",
      },
      NOW,
      undefined,
      { mainSession: { cards: new Map() } }
    );
    const second = await submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "Second version.",
        deadline: IN_TIME,
        options: OPTIONS,
        question: "Approve v2?",
        revises: first.id,
        title: "Second card",
      },
      NOW,
      undefined,
      { mainSession: { cards: new Map() } }
    );
    const staleWhy = await refusalOf(
      {
        context: "Third version targeting stale id.",
        deadline: IN_TIME,
        options: OPTIONS,
        question: "Approve v3?",
        revises: first.id,
        title: "Third card",
      },
      { mainSession: { cards: new Map() } }
    );
    expect(staleWhy).toContain(`${first.id} was replaced by ${second.id}`);
    expect(staleWhy).toContain("still open");
  });

  test("protections still refuse: outgoingProblemOf, VERIFIES_OWNER_ONLY_REFUSAL, edit:hand, and worker-only signin/admin", async () => {
    const withFakeDraft = await submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "Draft without outgoing mark.",
        deadline: IN_TIME,
        draft: { channel: "whatsapp", text: "Hello there", to: "Mai" },
        options: OPTIONS,
        question: "Send to Mai?",
        title: "Draft check",
      },
      NOW,
      () =>
        Promise.resolve({
          channel: "whatsapp" as const,
          chat: "chat:whatsapp|test",
          text: "Hello there",
          to: "Mai",
        })
    ).then(
      () => "",
      (e: unknown) => (e instanceof Error ? e.message : String(e))
    );
    expect(withFakeDraft).toContain("marked `outgoing`");

    const blockedDraftWithOutgoing = await submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "Copy-only draft with outgoing mark.",
        deadline: IN_TIME,
        draft: { channel: "whatsapp", text: "Hello there", to: "Mai" },
        options: [{ id: "send", label: "Send", outgoing: true }, OPTIONS[1]],
        question: "Send to Mai?",
        title: "Blocked draft check",
      },
      NOW,
      () =>
        Promise.resolve({
          channel: "whatsapp" as const,
          chat: "chat:whatsapp|test",
          sendBlocked: "bridge offline",
          text: "Hello there",
          to: "Mai",
        })
    ).then(
      () => "",
      (e: unknown) => (e instanceof Error ? e.message : String(e))
    );
    expect(blockedDraftWithOutgoing).toContain("no option is `outgoing`");

    const verifiesWhy = await refusalOf({
      context: "Confirm identity.",
      deadline: IN_TIME,
      options: [
        { id: "ok", label: "Confirm", verifiesOwner: true },
        { id: "no", label: "No" },
      ],
      question: "Confirm?",
      title: "Verify",
    });
    expect(verifiesWhy).toContain(
      "`verifiesOwner` and `unlocksHost` are internal"
    );

    const handWhy = await refusalOf({
      changed: ["edit:hand"],
      context: "Trying to stamp edit:hand.",
      deadline: IN_TIME,
      options: OPTIONS,
      question: "Approve?",
      title: "Hand edit guard",
    });
    expect(handWhy).toContain("`edit:hand` is his own edit");
  });

  test.skipIf(WINDOWS)(
    "protections still refuse worker-only admin",
    async () => {
      const adminWhy = await refusalOf({
        context: "Run a privileged command.",
        deadline: IN_TIME,
        needs: [
          {
            affects: "Test file",
            command: [realpathSync("/usr/bin/true"), "ok"],
            kind: "admin",
          },
        ],
        options: [
          { id: "run", label: "Run", runsAdmin: true },
          { id: "no", label: "No" },
        ],
        question: "Run it?",
        title: "Admin check",
      });
      expect(adminWhy).toContain("an `admin` card is a worker's");
    }
  );
});
