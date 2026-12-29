import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY, HOUR, MIN } from "../core/clock";
import { appendJsonl } from "../core/jsonl";
import { setSettings, settings } from "../core/settings";
import { LedgerEntry } from "../records/ledger-entry";
import { matterIdOf } from "../records/matter-event";
import { Observation } from "../records/observation";
import { buildIndex } from "../test-data/build-index";
import { madeBy } from "../test-data/record-fixtures";
import { readCorrections } from "./corrections/corrections";
import type { HoldsDeleted } from "./corrections/deletions";
import { deleteFromMemory } from "./delete-from-memory";
import { appendMatterEvent } from "./matters/matter-writer";
import { submitOwnerRequest } from "./needs-owner/submit-owner-request";
import { inOwnerRequestsTurn } from "./owner-requests/owner-requests-lock";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "./owner-requests/submitted-request-events";
import { settledBetween } from "./owner-requests/submitted-request-windows";
import {
  agentQuestionsNow,
  readOpenSubmittedRequest,
} from "./owner-requests/submitted-requests";
import {
  CORRECTIONS,
  INDEX,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
} from "./store/memory-paths";

// A draft goes with the deleted fact it was written from, through memory's own door, on made-up data: what he is shown
// is what goes, whatever his Send does meanwhile, and nothing brings the draft back.

const FACT = "obs_0000000000a1";
const T0 = new Date("2026-12-20T10:00:00.000Z");
const HOST = { addOnShownDerivedOf: () => Promise.resolve([]) };
const before = settings().sources;

const clean = () => {
  for (const path of [
    CORRECTIONS,
    INDEX,
    LEDGER,
    MATTER_LOG,
    OBSERVATIONS,
    OWNER_REQUESTS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
};
beforeEach(() => {
  clean();
  setSystemTime(T0);
  setSettings({ sources: [] });
  const fact = Observation.parse({
    about: "person:test-ana",
    area: null,
    at: "2026-12-19T08:00:00.000Z",
    confidence: 0.9,
    date: "2026-12-19",
    id: FACT,
    importance: 2,
    madeBy: { ...madeBy, unitHash: "0000000000000001" },
    modality: "fact",
    quote: "the blue boat is sold",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "w1" },
    speaker: "person:test-ana",
    subjects: ["person:test-ana"],
    text: "Ana sold the blue boat.",
    type: "news",
    tz: "Europe/Paris",
    unit: "unit_000000000001",
    validFrom: "2026-12-19",
    validTo: null,
    when: null,
  });
  appendJsonl(join(OBSERVATIONS, "2026-12-19.jsonl"), Observation, [fact]);
  buildIndex([fact], INDEX, {
    corrections: [],
    live: new Set(["unit_000000000001"]),
    retired: new Map(),
    standing: new Map(),
  });
});
afterEach(() => {
  clean();
  setSystemTime();
  setSettings({ sources: before });
});

const later = (ms: number) => setSystemTime(new Date(clock().getTime() + ms));
/** A draft card into made-up chat `chat`, linked to the fact unless told otherwise. */
const draftCard = async (
  chat: string,
  over: Record<string, unknown> = {},
  asker = "planner"
) => {
  const draft = {
    channel: "whatsapp" as const,
    styleDigest: "none",
    text: "Congrats on the boat",
    to: "Test Ana",
  };
  return (
    await submitOwnerRequest(
      asker,
      {
        context: `She [told him](life:${FACT}).`,
        deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
        draft,
        onSilence: "skip",
        options: [
          { id: "send", label: "Send", outgoing: true },
          { id: "skip", label: "Skip" },
        ],
        question: "Send this to Ana?",
        title: "Congratulate Ana",
        ...over,
      },
      clock(),
      () => Promise.resolve({ ...draft, chat: `${chat}@s.whatsapp.net` }),
      over.answersAsk !== undefined ? { assignment: "test" } : {}
    )
  ).id;
};
const line = (id: string, over: Record<string, unknown>) =>
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse({
      at: clock().toISOString(),
      id,
      schemaVersion: 3,
      ...over,
    }),
  ]);
const send = (id: string) =>
  line(id, { kind: "answered", options: ["send"], via: "session" });
const stateOf = (id: string) =>
  agentQuestionsNow().find((d) => d.id === id)?.state;

const ask = { refs: [FACT], said: "forget that she sold the boat" };
const previewOf = async () => {
  const p = await deleteFromMemory(ask, HOST);
  if (!("askAgain" in p)) {
    throw new Error("expected a preview");
  }
  return p;
};
const confirm = async (digest: string) =>
  await deleteFromMemory({ ...ask, confirm: digest }, HOST);
const deletions = () =>
  readCorrections().filter((c) => c.kind === "deleted").length;

test("he is shown what goes: open, waiting and held drafts, not one sent; none comes back", async () => {
  const open = await draftCard("33600000001");
  const waiting = await draftCard("33600000001", {}, "helper");
  const held = await draftCard("33600000002");
  line(held, {
    kind: "delivered",
    until: new Date(clock().getTime() + HOUR).toISOString(),
    verdict: "hold",
  });
  const sent = await draftCard("33600000003");
  send(sent);
  line(sent, { eventId: "m9", kind: "sent" });
  const unlinked = await draftCard("33600000004", {
    context: "Congrats are due.",
  });
  const p = await previewOf();
  expect([...p.reaches.cards].toSorted()).toEqual(
    [open, waiting, held].toSorted()
  );
  expect(p.cardLines).toEqual([
    "This also withdraws 3 cards.",
    "1 open draft stays. Life can’t tell if it uses this.",
  ]);
  expect(p.unlinkedDrafts).toEqual([unlinked]);
  later(MIN);
  const done = await confirm(p.confirm);
  expect("withdrawn" in done && [...done.withdrawn].toSorted()).toEqual(
    [open, waiting, held].toSorted()
  );
  later(2 * HOUR);
  expect([open, waiting, held].map(stateOf)).toEqual([
    "withdrawn",
    "withdrawn",
    "withdrawn",
  ]);
  expect([stateOf(sent), stateOf(unlinked)]).toEqual(["answered", "open"]);
  expect(() => readOpenSubmittedRequest(open, clock())).toThrow("withdrawn");
});

test("an unlinked draft changes no digest: naming it asks nothing more of him", async () => {
  await draftCard("33600000001");
  const { confirm: digest } = await previewOf();
  await draftCard("33600000004", { context: "Congrats are due." });
  expect((await previewOf()).confirm).toBe(digest);
});

test("his Send first: it goes, and the confirm writes nothing but shows him the new set", async () => {
  const id = await draftCard("33600000001");
  const p = await previewOf();
  send(id);
  const again = await confirm(p.confirm);
  expect("askAgain" in again && again.cardLines).toEqual([
    "1 message is already being sent.",
  ]);
  expect(deletions()).toBe(0);
  expect(stateOf(id)).toBe("answered");
});

test("his Send lands while the confirm waits for the cards: nothing is written, whatever was planned", async () => {
  const id = await draftCard("33600000001");
  const p = await previewOf();
  const { promise: isPlanned, resolve: planned } =
    Promise.withResolvers<void>();
  let confirming: ReturnType<typeof deleteFromMemory> | undefined;
  await inOwnerRequestsTurn(async () => {
    confirming = deleteFromMemory(
      { ...ask, confirm: p.confirm },
      { ...HOST, onPlanned: () => planned() }
    );
    await isPlanned;
    send(id);
  });
  const again = await confirming;
  expect(again && "askAgain" in again && again.reaches.cards).toEqual([]);
  expect(deletions()).toBe(0);
});

test("a send that never went, his Undo or what a send left never opens the draft again", async () => {
  const failed = await draftCard("33600000001");
  const undone = await draftCard("33600000002");
  send(failed);
  send(undone);
  const p = await previewOf();
  expect(p.reaches.cards).toEqual([]);
  await confirm(p.confirm);
  later(MIN);
  line(failed, { error: "not sent: offline", kind: "send-failed" });
  line(undone, { eventId: "m1", kind: "sent" });
  expect(stateOf(undone)).toBe("answered");
  later(MIN);
  const from = clock();
  line(undone, { kind: "answer-withdrawn", unsent: "m1" });
  expect([stateOf(failed), stateOf(undone)]).toEqual([
    "withdrawn",
    "withdrawn",
  ]);
  // Its asker hears it as it reopens, long after the deletion's own window.
  expect(
    settledBetween(agentQuestionsNow(), from, new Date(from.getTime() + 1)).map(
      (d) => d.id
    )
  ).toEqual([undone]);
});

test("the same confirmed deletion again, at once or later, reads as deleted, takes nothing more and writes one line", async () => {
  const id = await draftCard("33600000001");
  const p = await previewOf();
  const both = await Promise.all([confirm(p.confirm), confirm(p.confirm)]);
  const fresh = await draftCard("33600000002", {
    context: "Congrats are due.",
  });
  await expect(confirm(p.confirm)).rejects.toThrow("already deleted");
  for (const done of both) {
    expect("reindexed" in done).toBe(true);
  }
  expect(deletions()).toBe(1);
  expect([stateOf(id), stateOf(fresh)]).toEqual(["withdrawn", "open"]);
});

test("a card on the matter goes by when its deleted source was said, not when the matter noted it", async () => {
  const noted = (at: string, said: string, key: string) =>
    appendMatterEvent({
      at,
      by: "owner",
      goal: "Congratulate Ana",
      kind: "opened",
      matterId: matterIdOf(key, FACT),
      origin: "ask",
      people: [],
      primary: { at: said, ref: FACT },
      projects: [],
    }).event;
  const opened = noted(
    new Date(T0.getTime() + HOUR).toISOString(),
    "2026-12-19T08:00:00.000Z",
    "boat"
  );
  if (!opened) {
    throw new Error("expected a matter");
  }
  // Asked before the matter wrote its event, and after its source was said.
  const id = await draftCard("33600000001", {
    context: "Congrats are due.",
    subject: opened.matterId,
  });
  expect(agentQuestionsNow().find((d) => d.id === id)?.matter).toBe(
    opened.matterId
  );
  expect((await previewOf()).reaches.cards).toEqual([id]);
});

test("an ask on a thread copy takes its draft with it", async () => {
  const linked = async (entry: number) => {
    const answersAsk = `entry_00000000000${entry}`;
    appendJsonl(LEDGER, LedgerEntry, [
      {
        after: { entry },
        at: T0.toISOString(),
        id: answersAsk,
        kind: "ask",
        result: "ok",
        schemaVersion: 1,
        target: "agent",
        via: "session",
        why: "Ask about the boat",
      },
    ]);
    return await draftCard(`3360000000${entry}`, {
      answersAsk,
      context: "Congrats are due.",
    });
  };
  const id = await linked(7);
  const next = await linked(8);
  const host = {
    ...HOST,
    thread: {
      entryWords: () => undefined,
      reminderWords: () => undefined,
      saidAloud: () => false,
      holding: (holds: HoldsDeleted) =>
        [FACT, id].flatMap((ref, i) =>
          holds([], [ref])
            ? [{ id: `thread:${7 + i}`, kind: "thread entry" as const }]
            : []
        ),
    },
  };
  const p = await deleteFromMemory(ask, host);
  if (!("askAgain" in p)) {
    throw new Error("expected a preview");
  }
  expect(p.copies.map((c) => c.id)).toEqual(["thread:7", "thread:8"]);
  await deleteFromMemory({ ...ask, confirm: p.confirm }, host);
  expect(p.reaches.cards.toSorted()).toEqual([id, next].toSorted());
  expect(() => readOpenSubmittedRequest(id, clock())).toThrow("withdrawn");
});

test("a new already answered draft changes the permanent markers while confirmation waits", async () => {
  const p = await previewOf();
  const { promise: isPlanned, resolve: planned } =
    Promise.withResolvers<void>();
  const writing = inOwnerRequestsTurn(async () => {
    await isPlanned;
    const id = await draftCard("33600000001");
    send(id);
    return id;
  });
  const again = await deleteFromMemory(
    { ...ask, confirm: p.confirm },
    { ...HOST, onPlanned: () => planned() }
  );
  const id = await writing;
  expect(deletions()).toBe(0);
  if (!("askAgain" in again)) {
    throw new Error("expected a new preview");
  }
  expect(again.confirm).not.toBe(p.confirm);
  await confirm(again.confirm);
  line(id, { error: "not sent: offline", kind: "send-failed" });
  expect(stateOf(id)).toBe("withdrawn");
});

test("a matter opening matching only the words goes without its unrelated draft", async () => {
  const matterId = matterIdOf("other", "obs_0000000000b2");
  const opening = appendMatterEvent({
    at: T0.toISOString(),
    by: "owner",
    goal: "the blue boat is sold",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: T0.toISOString(), ref: "obs_0000000000b2" },
    projects: [],
  }).event;
  const id = await draftCard("33600000001", {
    context: "Arrange the pickup.",
    subject: matterId,
  });
  const p = await previewOf();
  expect(p.matterEvents).toContain(opening?.id);
  await confirm(p.confirm);
  expect(p.reaches.cards).toEqual([]);
  expect(stateOf(id)).toBe("open");
});
