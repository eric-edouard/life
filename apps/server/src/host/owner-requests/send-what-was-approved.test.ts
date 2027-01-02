import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import {
  cardVersionOf,
  isStaleVersion,
  STALE_OWNER_REQUEST,
} from "../../memory/owner-requests/owner-request-version";
import {
  OWNER_REQUESTS,
  SubmittedRequestDetails,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readPendingOwnerRequests } from "../open-requests/open-requests";
import { answerWithResult, editDraftWithVersion } from "./answer-result";

// Send goes when what he approves is unchanged, whatever else moved on the card since his phone read it, and is refused,
// with nothing sent, when it changed (2 Jan 2027: a draft nobody changed answered "This draft changed" on every try).

const NOW = new Date("2026-12-18T10:00:00.000Z");
const ID = "dec_00000000ab01";
const MATTER = "matter_200000000001";

const clean = () => {
  setSystemTime();
  rmSync(CORRECTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(`${MATTER_LOG}.sqlite`, { force: true });
  rmSync(LEDGER, { force: true });
  rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
};
beforeEach(() => {
  clean();
  setSystemTime(NOW);
});
afterEach(clean);

const DRAFT = {
  channel: "whatsapp" as const,
  chat: "whatsapp:33600000001@s.whatsapp.net",
  text: "Yes, see you at six.",
  // Stored before chats were named: an account id, drawn as a phone number.
  to: "+33600000001 (WA)",
};

const seed = (over: Partial<SubmittedRequestDetails> = {}) =>
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [
    {
      ask: "Send reply to Nora",
      asker: "agent_reply",
      at: new Date(NOW.getTime() - HOUR).toISOString(),
      context: "Nora asked whether dinner is still on at six.",
      deadline: new Date(NOW.getTime() + 24 * HOUR).toISOString(),
      draft: DRAFT,
      id: ID,
      kind: "asked",
      links: [],
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "drop", label: "Don't send" },
      ],
      question: "Send this reply to Nora?",
      recommended: "send",
      schemaVersion: 3,
      title: "Reply to Nora",
      ...over,
    },
  ]);

/** The card as its chat page reads it: with the version his tap there names. */
const onChatPage = async () => {
  const card = agentQuestionsNow().find((d) => d.id === ID);
  if (!card) {
    throw new Error("no card");
  }
  return await readSubmittedRequestVersion(card);
};
const inList = async () => {
  const res = await readPendingOwnerRequests(20, { his: true });
  const card =
    "unchanged" in res
      ? undefined
      : res.requestsForOwner.find((c) => c.ref === ID);
  if (!card) {
    throw new Error("not listed");
  }
  return card;
};

let sent = 0;
const answer = (
  cardVersion: string,
  options = ["send"],
  more: { note?: string } = {}
) =>
  answerWithResult(
    ID,
    { cardVersion, options, ...more },
    {
      deliver: () => {
        sent += 1;
        return Promise.resolve(["m_sent"]);
      },
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" },
      report: () => undefined,
    }
  );
beforeEach(() => {
  sent = 0;
});

test("send-what-was-approved: a recipient drawn by another name than stored has one version everywhere, and Send goes from the chat page", async () => {
  seed();
  const version = await onChatPage();
  const listed = await inList();
  expect(listed.draft?.to).not.toBe(DRAFT.to);
  expect(listed.cardVersion).toBe(version);
  await answer(version);
  expect(sent).toBe(1);
});

test("send-what-was-approved: a send time that passed leaves one version, which the card read before no longer has", async () => {
  seed({ sendAt: new Date(NOW.getTime() + 30 * MIN).toISOString() });
  const before = await onChatPage();
  expect((await inList()).cardVersion).toBe(before);
  setSystemTime(new Date(NOW.getTime() + HOUR));
  const after = await onChatPage();
  // The cached list turns over with the clock alone.
  expect((await inList()).cardVersion).toBe(after);
  await expect(answer(before)).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(sent).toBe(0);
  await answer(after);
  expect(sent).toBe(1);
});

const matterWith = (...steps: string[]) => {
  rmSync(MATTER_LOG, { force: true });
  rmSync(`${MATTER_LOG}.sqlite`, { force: true });
  rmSync(LEDGER, { force: true });
  appendJsonl(
    LEDGER,
    LedgerEntry,
    steps.map((id) =>
      action({
        after: { list: "Home", title: "Answer Nora" },
        at: "2026-12-18T09:00:00.000Z",
        id,
        target: `reminder:${id}`,
      })
    )
  );
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      goal: "Dinner with Nora",
      id: MATTER,
      matterKey: MATTER,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: steps[0] ?? "" },
      steps: steps.map((ref) => ({
        kind: "todo_item" as const,
        ref,
        text: "Answer Nora",
      })),
      title: "Dinner",
    },
  ]);
};

test("send-what-was-approved: what surrounds the draft moved after the phone read it: Send goes, an option that closes something is refused", async () => {
  matterWith("entry_200000000001");
  seed({
    askAgainAt: new Date(NOW.getTime() + 30 * MIN).toISOString(),
    matter: MATTER,
    subject: "entry_200000000001",
  });
  const read = await onChatPage();
  // The matter gains a step, so the option that closes this one no longer closes the matter.
  matterWith("entry_200000000001", "entry_200000000002");
  const withStep = await onChatPage();
  expect(withStep).not.toBe(read);
  // And Life's return time passes, by the clock alone.
  setSystemTime(new Date(NOW.getTime() + HOUR));
  expect(await onChatPage()).not.toBe(withStep);
  const closing = (await inList()).options.find(
    (o) => o.closes !== undefined
  )?.id;
  expect(closing).toBeDefined();
  await expect(answer(read, [closing ?? ""])).rejects.toThrow(
    STALE_OWNER_REQUEST
  );
  await expect(answer(read, ["send"], { note: "and say hi" })).rejects.toThrow(
    STALE_OWNER_REQUEST
  );
  expect(readAll().get(ID)?.answer).toBeUndefined();
  await answer(read);
  expect(sent).toBe(1);
});

test("send-what-was-approved: his hand edit goes too when only the surroundings moved", async () => {
  seed({ askAgainAt: new Date(NOW.getTime() + 30 * MIN).toISOString() });
  const read = await onChatPage();
  setSystemTime(new Date(NOW.getTime() + HOUR));
  const edited = await editDraftWithVersion(
    ID,
    { bubbles: [{ i: 0, text: "See you at seven." }] },
    read
  );
  // The words he had read are no longer the draft's: a Send of them is refused, one of the new ones goes.
  await expect(answer(read)).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(sent).toBe(0);
  await answer(String(edited.cardVersion));
  expect(sent).toBe(1);
});

test("send-what-was-approved: changed words are refused in the turn that writes, nothing recorded", async () => {
  seed();
  const read = await onChatPage();
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      at: NOW.toISOString(),
      bubblesByOwner: [0],
      draft: { ...DRAFT, text: "No." },
      id: ID,
      kind: "draft-edited",
      schemaVersion: 3,
    },
  ]);
  await expect(
    answerSubmittedRequest(ID, ["send"], undefined, {
      version: { named: read },
      via: "connector",
    })
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readAll().get(ID)?.answer).toBeUndefined();
});

test("send-what-was-approved: every part he approves moves the draft's half, nothing else does", () => {
  const options = [
    { id: "send", label: "Send", outgoing: true as const, takes: null },
    { id: "no", label: "No", takes: null },
  ];
  const card = {
    about: [],
    draft: DRAFT,
    goal: null,
    group: "agent question" as const,
    options,
    ref: ID,
    subject: null,
  };
  const file = {
    mime: "application/pdf",
    name: "menu.pdf",
    path: "/tmp/menu.pdf",
    sha256: "a".repeat(64),
    size: 3,
  };
  const withFile = { ...card, draft: { ...DRAFT, files: [file] } };
  const base = cardVersionOf(card);
  const isStale = (now: string, from = base) => isStaleVersion(from, now, true);
  for (const moved of [
    { ...card, draft: { ...DRAFT, text: "Yes." } },
    { ...card, draft: { ...DRAFT, chat: "whatsapp:other" } },
    { ...card, draft: { ...DRAFT, to: "Sam" } },
    withFile,
    { ...card, sendAt: "2026-12-19T10:00:00.000Z" },
    { ...card, ref: "dec_00000000ab02" },
    {
      ...card,
      options: options.map((o) =>
        o.id === "send" ? { ...o, ends: "step" as const } : o
      ),
    },
  ]) {
    expect(isStale(cardVersionOf(moved))).toBe(true);
  }
  expect(
    isStale(
      cardVersionOf({
        ...card,
        draft: { ...DRAFT, files: [{ ...file, sha256: "b".repeat(64) }] },
      }),
      cardVersionOf(withFile)
    )
  ).toBe(true);
  expect(
    isStale(
      cardVersionOf(card, {
        blockedBy: {
          at: NOW.toISOString(),
          by: "Nora",
          id: null,
          sameSecond: [],
          text: "Wait",
        },
      })
    )
  ).toBe(true);
  for (const same of [
    cardVersionOf({ ...card, subject: "obs_1" }),
    cardVersionOf({ ...card, options: options.slice(0, 1) }),
    cardVersionOf(card, { askAgainAt: "2026-12-19T10:00:00.000Z" }),
    cardVersionOf(card, { doneSeen: { state: "maybe" } }),
    cardVersionOf(card, { closures: [] }),
  ]) {
    expect(same).not.toBe(base);
    expect(isStale(same)).toBe(false);
    expect(isStaleVersion(base, same, false)).toBe(true);
  }
  expect(isStaleVersion(undefined, base, true)).toBe(true);
});
