import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { DAY, MIN } from "../../core/clock";
import { TEST_SHARES_COPY } from "../../core/paths";
import { refusalKindOf } from "../../core/refused";
import { source } from "../../test-data/draft-sources";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { recordDeliveredIfPending } from "../needs-owner/checked-background-writes";
import { editDraftByHand } from "../needs-owner/hand-edit";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { agentQuestionVersionOf } from "../needs-owner/submitted-request-summary";
import * as sourcesModule from "../units/sources";
import { withdrawAnswer } from "./owner-request-after-answer";
import { DRAFT_CHANGED, sendOnAnswer } from "./owner-request-send";
import { draftVersionOf } from "./owner-request-version";
import {
  inOwnerRequestsTurn,
  isInOwnerRequestsTurn,
  OWNER_REQUESTS_BUSY,
  OWNER_REQUESTS_LOCK,
} from "./owner-requests-lock";
import type { Answered } from "./submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";
import { readAll } from "./submitted-request-state";
import { agentQuestionsNow } from "./submitted-requests";

// The owner-requests lock across processes (plan 2026-12-18-unified-draft, decision 2 and rev 4/5): a real second Bun
// process (`test-data/owner-requests-second-process.ts`) edits a card while this one answers, gates or redrafts it. A
// card never changes between a writer's check and its line; whoever comes second is refused and writes nothing.

const HOLDER = "agt_0a0a";
const readChat = () =>
  Promise.resolve({
    channel: "whatsapp",
    chat: "120363@g.us",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  });
const card = (over = {}) => ({
  agent: HOLDER,
  context: "A made-up reason to ask.",
  deadline: new Date(Date.now() + 2 * DAY).toISOString(),
  draft: {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  },
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "skip", label: "Skip" },
  ],
  question: "Send this to the group?",
  title: "Reply to the group",
  ...over,
});
const ask = (over = {}, held = {}) =>
  submitOwnerRequest("agent_service", card(over), new Date(), readChat, held);
/** The card's version as his app reads it now. */
const versionOf = (id: string) => {
  const d = readAll().get(id);
  if (!d) {
    throw new Error(`no card ${id}`);
  }
  return agentQuestionVersionOf(d);
};
const LineSummary = z.object({ id: z.string(), kind: z.string() });
const linesOf = (id: string) =>
  readFileSync(OWNER_REQUESTS, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => LineSummary.parse(JSON.parse(l)))
    .filter((l) => l.id === id);

const SECOND = join(
  import.meta.dir,
  "..",
  "..",
  "test-data",
  "owner-requests-second-process.ts"
);

/** The second process running `action` on card `id`; `steps` resolves each step it says, by name. */
function secondProcess(action: string, id: string, holdMs = 0) {
  const child = Bun.spawn(
    [process.execPath, SECOND, action, id, String(holdMs)],
    {
      // A test process too, on this test's own copy of the made-up data.
      env: { ...process.env, [TEST_SHARES_COPY]: "1", NODE_ENV: "test" },
      stderr: "inherit",
      stdout: "pipe",
    }
  );
  const seen = new Map<string, PromiseWithResolvers<unknown>>();
  const stepOf = (name: string) => {
    const known = seen.get(name) ?? Promise.withResolvers<unknown>();
    seen.set(name, known);
    return known;
  };
  const reading = (async () => {
    let buffered = "";
    for await (const chunk of child.stdout) {
      buffered += new TextDecoder().decode(chunk);
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        const { detail, step } = z
          .object({ detail: z.unknown(), step: z.string() })
          .parse(JSON.parse(line));
        stepOf(step).resolve(detail);
      }
    }
  })();
  // A broken line fails the test that waits on its step, by its 20 s bound.
  reading.catch(() => undefined);
  return {
    exited: child.exited,
    step: (name: string) =>
      Promise.race([
        stepOf(name).promise,
        Bun.sleep(20_000).then(() => {
          child.kill();
          throw new Error(`the second process never said ${name}`);
        }),
      ]),
  };
}

const refusalOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => ({
      kind: refusalKindOf(e),
      message: e instanceof Error ? e.message : String(e),
    })
  );

let sources: { mockRestore: () => void };
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(OWNER_REQUESTS_LOCK, { force: true });
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    source("whatsapp", []),
  ]);
});
afterEach(() => {
  sources.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("owner-requests-lock-answer-vs-edit: his answer waits while another process edits the card, then is refused and writes nothing", async () => {
  const { id } = await ask();
  const read = versionOf(id);
  const other = secondProcess("hold-and-edit", id, 400);
  await other.step("held");
  const started = performance.now();
  const sends: unknown[] = [];
  const answered = await refusalOf(
    answerSubmittedRequest(id, ["send"], undefined, {
      deliver: (draft) => {
        sends.push(draft);
        return Promise.resolve(["$ev"]);
      },
      version: { named: read },
      via: "connector",
    })
  );
  // It waited for the other process's turn, then read the card as that process left it.
  expect(performance.now() - started).toBeGreaterThanOrEqual(300);
  await other.step("released");
  // His edit changed the card his answer named: refused, nothing written, nothing sent.
  expect(answered?.kind).toBe("card_moved");
  expect(sends).toEqual([]);
  expect(linesOf(id).map((l) => l.kind)).toEqual(["asked", "draft-edited"]);
  expect(await other.exited).toBe(0);
});

test("owner-requests-lock-edit-vs-answer: an edit from another process after his answer is refused; only his answered words go", async () => {
  const { id } = await ask();
  const read = versionOf(id);
  const sent: string[] = [];
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: async (draft, _txn, steps) => {
      await steps.beforeHandOff?.();
      sent.push(draft.text ?? "");
      return ["$ev"];
    },
    version: { named: read },
    via: "connector",
  });
  const other = secondProcess("edit", id);
  const edited = await other.step("edited");
  expect(
    typeof edited === "object" &&
      edited !== null &&
      "refused" in edited &&
      typeof edited.refused === "string"
      ? edited.refused
      : ""
  ).toContain(`${id} is answered`);
  expect(sent).toEqual(["See you at seven"]);
  expect(linesOf(id).map((l) => l.kind)).toEqual([
    "asked",
    "answered",
    "send-started",
    "sent",
  ]);
});

test("owner-requests-lock-submit-vs-edit: an agent's redraft whose card he edited in another process after its read is refused, nothing written", async () => {
  const { id } = await ask();
  const other = secondProcess("edit", id);
  const before = readFileSync(OWNER_REQUESTS, "utf8");
  let lines = "";
  const refused = await refusalOf(
    ask(
      { changed: ["edit:words"] },
      {
        // Its checks run after its first read: there, his edit lands in the other process.
        checkAgent: async () => {
          await other.step("edited");
          lines = readFileSync(OWNER_REQUESTS, "utf8");
          return {};
        },
      }
    )
  );
  expect(refused?.message).toContain("changed since you read");
  expect(lines.startsWith(before)).toBe(true);
  // Only his edit's lines were added; the agent's redraft wrote nothing.
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(lines);
  expect(await other.exited).toBe(0);
});

test("owner-requests-lock-submit-vs-edit-early: his edit landing while the redraft resolves its chat (before any card read) still refuses it, nothing written", async () => {
  const { id } = await ask();
  const other = secondProcess("edit", id);
  const before = readFileSync(OWNER_REQUESTS, "utf8");
  let lines = "";
  const refused = await refusalOf(
    submitOwnerRequest(
      "agent_service",
      card({ changed: ["edit:words"] }),
      new Date(),
      // The draft's chat is resolved before the contest reads the cards: his edit lands there, in the other process.
      async () => {
        await other.step("edited");
        lines = readFileSync(OWNER_REQUESTS, "utf8");
        return await readChat();
      }
    )
  );
  expect(refused?.message).toContain("changed since you read");
  expect(lines.startsWith(before)).toBe(true);
  expect(lines).not.toBe(before);
  // Only his edit's lines were added; the agent's redraft withdrew nothing.
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(lines);
  expect(await other.exited).toBe(0);
});

test("owner-requests-gate-skips-hand-edited: a card carrying his hand edit is never delivered by the gate, even with no delivery stored beside the edit", async () => {
  const { id } = await ask({ ask: "Send this to the group?" });
  // His edit's line alone, as a copy stored before the edit wrote its own silent delivery.
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({
      at: new Date().toISOString(),
      bubblesByOwner: [0],
      draft: { ...readAll().get(id)?.draft, text: "See you at eight" },
      id,
      kind: "draft-edited",
      schemaVersion: OWNER_REQUESTS_VERSION,
    })}\n`
  );
  expect(
    await recordDeliveredIfPending(id, { verdict: "deliver" }, new Date())
  ).toBeUndefined();
  expect(linesOf(id).some((l) => l.kind === "delivered")).toBe(false);
});

test("owner-requests-lock-gate-vs-edit: the gate's verdict on a card another process edited meanwhile writes nothing", async () => {
  const { id } = await ask();
  const now = new Date();
  const other = secondProcess("hold-and-edit", id, 200);
  await other.step("held");
  expect(
    await recordDeliveredIfPending(id, { verdict: "deliver" }, now)
  ).toBeUndefined();
  await other.step("released");
  expect(linesOf(id).some((l) => l.kind === "delivered")).toBe(false);
  expect(await other.exited).toBe(0);
});

test("owner-requests-lock-bounded: a turn another process holds past the wait is refused busy, and the lock is let go on a throw", async () => {
  const { id } = await ask();
  const other = secondProcess("hold-and-edit", id, 1500);
  await other.step("held");
  expect(
    (await refusalOf(inOwnerRequestsTurn(() => "never", 100)))?.message
  ).toContain(OWNER_REQUESTS_BUSY);
  await other.step("released");
  await expect(
    inOwnerRequestsTurn(() => {
      throw new Error("a writer's own failure");
    })
  ).rejects.toThrow("a writer's own failure");
  // Released in its finally: the next turn takes it at once.
  expect(await inOwnerRequestsTurn(() => "next", 100)).toBe("next");
  // A writer inside the turn runs in it, never waits on itself.
  expect(
    await inOwnerRequestsTurn(() => inOwnerRequestsTurn(() => "inner", 100))
  ).toBe("inner");
  // Work a turn started that outlives it is outside the turn: it waits for the lock like any other writer.
  const { promise: ended, resolve: end } = Promise.withResolvers<void>();
  let later: Promise<boolean> | undefined;
  await inOwnerRequestsTurn(() => {
    later = ended.then(() => isInOwnerRequestsTurn());
  });
  end();
  expect(await later).toBe(false);
  expect(await other.exited).toBe(0);
});

test("owner-requests-lock-undo-then-send: a send whose answer was undone and answered again goes nowhere; only the newer answer sends, once", async () => {
  const { id } = await ask();
  const sent: string[] = [];
  const deliver = async (
    draft: { text?: string },
    _txn: string,
    steps: { beforeHandOff?: () => Promise<void> }
  ) => {
    await steps.beforeHandOff?.();
    sent.push(draft.text ?? "");
    return [`$ev${sent.length}`];
  };
  // His first Send, recorded as his app's answer writes it, its send not yet had its turn (as after a crash between them).
  const stored0 = readAll().get(id);
  const firstAnswer: Answered = {
    at: new Date().toISOString(),
    cardVersion: versionOf(id),
    ...(stored0?.draft ? { draftVersion: draftVersionOf(stored0.draft) } : {}),
    id,
    kind: "answered",
    options: ["send"],
    schemaVersion: OWNER_REQUESTS_VERSION,
    via: "connector",
  };
  appendFileSync(OWNER_REQUESTS, `${JSON.stringify(firstAnswer)}\n`);
  // His Undo while that first send still waits its turn: allowed, nothing started.
  await withdrawAnswer(id);
  // He edits the same card and sends it.
  await editDraftByHand(id, {
    bubbles: [{ i: 0, text: "See you at eight" }],
  });
  const read = versionOf(id);
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver,
    version: { named: read },
    via: "connector",
  });
  // The first send's turn comes late, carrying the undone answer: refused, nothing written, nothing sent.
  const stored = readAll().get(id);
  if (!stored?.draft) {
    throw new Error("no stored draft");
  }
  const linesBefore = linesOf(id).length;
  const late = await refusalOf(
    sendOnAnswer(
      { ...stored, answer: firstAnswer, draft: stored.draft },
      { deliver }
    )
  );
  expect(late?.kind).toBe("card_moved");
  expect(sent).toEqual(["See you at eight"]);
  expect(linesOf(id).map((l) => l.kind)).toEqual([
    "asked",
    "answered",
    "answer-withdrawn",
    "draft-edited",
    "answered",
    "send-started",
    "sent",
  ]);
  expect(linesOf(id)).toHaveLength(linesBefore);
});

test("owner-requests-send-draft-changed: a standing answer whose stored draft is not the one it named never sends: not sent, the card open again", async () => {
  const { id } = await ask();
  const stored = readAll().get(id);
  if (!stored?.draft) {
    throw new Error("no draft");
  }
  // An answer naming other words than the stored draft's (the backstop's own case).
  const answer: Answered = {
    at: new Date().toISOString(),
    draftVersion: draftVersionOf({ ...stored.draft, text: "Other words" }),
    id,
    kind: "answered",
    options: ["send"],
    schemaVersion: OWNER_REQUESTS_VERSION,
    via: "connector",
  };
  appendFileSync(OWNER_REQUESTS, `${JSON.stringify(answer)}\n`);
  const sent: unknown[] = [];
  const outcome = await sendOnAnswer(
    { ...stored, answer, draft: stored.draft },
    {
      deliver: (d) => {
        sent.push(d);
        return Promise.resolve(["$ev"]);
      },
    }
  );
  expect(outcome).toMatchObject({
    error: `not sent: ${DRAFT_CHANGED}`,
    kind: "send-failed",
  });
  expect(sent).toEqual([]);
  expect(
    agentQuestionsNow(new Date(Date.now() + MIN)).find((d) => d.id === id)
      ?.state
  ).toBe("open");
});

/** His Send on card `id` as his app's answer writes it, then its send's `not sent:` outcome `why`. */
const sendThatFails = (id: string, why: string) => {
  const stored = readAll().get(id);
  const lines = [
    {
      at: new Date().toISOString(),
      cardVersion: versionOf(id),
      ...(stored?.draft ? { draftVersion: draftVersionOf(stored.draft) } : {}),
      id,
      kind: "answered",
      options: ["send"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      via: "connector",
    },
    {
      at: new Date().toISOString(),
      error: `not sent: ${why}`,
      id,
      kind: "send-failed",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ];
  appendFileSync(
    OWNER_REQUESTS,
    lines.map((l) => `${JSON.stringify(l)}\n`).join("")
  );
};

test("hand-edit-clears-not-sent: his edit clears a stale `not sent:` reason (kept in `voided` for since), and a send of his words that fails again shows its own", async () => {
  const { id } = await ask();
  sendThatFails(id, "Ben wrote since");
  expect(readAll().get(id)?.notSent?.error).toBe("not sent: Ben wrote since");
  await editDraftByHand(id, { bubbles: [{ i: 0, text: "See you at eight" }] });
  const edited = readAll().get(id);
  expect(edited?.notSent).toBeUndefined();
  expect(edited?.voided?.[0]?.notSent?.error).toBe("not sent: Ben wrote since");
  sendThatFails(id, "Kit wrote since");
  expect(readAll().get(id)?.notSent?.error).toBe("not sent: Kit wrote since");
});
