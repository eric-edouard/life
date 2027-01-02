import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  MatterNow,
  MatterWatch,
  RawRef,
} from "../../records/matter-event";
import { matterNowFixture } from "../../test-data/test-matters";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { screenChunk } from "./matter-arrival";
import { observeMatter } from "./matter-observer";
import type { BuildOutcome } from "./matter-observer-action-parts";
import { ObserverAction } from "./matter-observer-action-parts";
import { buildObserverAction } from "./matter-observer-actions";
import { defaultObserverReaders } from "./matter-observer-readers";

// Reply matters (`reply:<chat key>`): who wrote the message is in the matter even when the model names no one (the trust
// boundary reads it), and a chat holds one open reply matter whatever message opened it.

const AT = "2026-12-02T10:00:00.000Z";
const CHAT = "!synthChatKai";
/** Repeats that make a line longer than a quote may be. */
const PAST_A_QUOTE = 30;
/** The watch of a reply matter on `chat`: it ends when he answers there. */
const answerWatchOf = (chat: string): MatterWatch => ({
  ends: false,
  expects: "Avery answers Kai",
  triggers: [{ chat, from_me: true }],
});
const itemOf = (n: number): MatterBatchItem => ({
  at: AT,
  channel: "line",
  chat: CHAT,
  people: ["person:kai"],
  ref: `msg:line|line:${CHAT}/${n}`,
  text: "Kai: free tomorrow?",
});
const sourceOf = (n: number): RawRef => ({
  at: AT,
  quote: "free tomorrow?",
  ref: itemOf(n).ref,
});

const openReply = (
  n: number,
  lookup: MatterNow[] = [],
  over: {
    extra?: RawRef;
    item?: Partial<MatterBatchItem>;
    matterKey?: string;
    people?: string[];
  } = {}
): BuildOutcome =>
  buildObserverAction(
    ObserverAction.parse({
      action: "open",
      delivery: "private",
      evidence: "strong",
      goal: "Avery answers Kai about tomorrow",
      impact: "low",
      matterKey: over.matterKey ?? `reply:${CHAT}`,
      ...(over.people ? { people: over.people } : {}),
      primary: sourceOf(n).ref,
      sources: [sourceOf(n), ...(over.extra ? [over.extra] : [])],
      title: "Reply to Kai",
      watch: answerWatchOf(CHAT),
    }),
    {
      at: AT,
      byId: new Map(),
      items: [{ ...itemOf(n), ...over.item }],
      lookup,
      nowMs: Date.parse(AT),
      policyHashOf: () => "test-policy",
      readInRun: new Map([
        [sourceOf(n).ref, { text: "free tomorrow?" }],
        ...(over.extra
          ? [[over.extra.ref, { text: over.extra.quote ?? "" }] as const]
          : []),
      ]),
      roundNotes: new Map(),
    }
  );

const draftsOf = (o: BuildOutcome) => {
  if ("rejection" in o) {
    throw new Error(o.rejection.reason);
  }
  return o;
};

test("reply-matter-people-from-sources: a reply matter the model names no one on involves who wrote it", () => {
  const opened = draftsOf(openReply(1)).drafts.find((d) => d.kind === "opened");
  expect(opened && "people" in opened ? opened.people : undefined).toEqual([
    "person:kai",
  ]);
});

test("reply-matter-one-per-chat: a newer message's open lands on the chat's open reply matter", () => {
  const first = draftsOf(openReply(1));
  const existing = matterNowFixture({
    at: AT,
    delivery: "private",
    evidence: "strong",
    goal: "Avery answers Kai about tomorrow",
    id: first.matterId,
    impact: "low",
    matterKey: `reply:${CHAT}`,
    people: ["person:kai"],
    primary: {
      at: AT,
      channel: "line",
      quote: "free tomorrow?",
      ref: sourceOf(1).ref,
    },
    steps: [],
    title: "Reply to Kai",
  });
  expect(draftsOf(openReply(2, [existing])).matterId).toBe(first.matterId);
  // Another key keeps one matter per opening message.
  expect(draftsOf(openReply(2)).matterId).not.toBe(first.matterId);
});

const peopleOf = (o: BuildOutcome) => {
  const opened = draftsOf(o).drafts.find((d) => d.kind === "opened");
  return opened && "people" in opened ? opened.people : undefined;
};

describe("reply matter groups", () => {
  test("reply-matter-group-allowed: a reply matter in a group records only who actually wrote the cited message", () => {
    expect(
      peopleOf(
        openReply(1, [], {
          item: {
            people: ["person:kai", "person:sam"],
            sender: "person:kai",
          },
        })
      )
    ).toStrictEqual(["person:kai"]);
  });

  test("reply-matter-group-stranger-sender: a stranger writing in a group with known participants keeps empty people so known participants never vouch for them", () => {
    expect(
      peopleOf(
        openReply(1, [], {
          item: {
            people: ["unknown:Leo", "person:kai"],
            sender: "unknown:Leo",
          },
        })
      )
    ).toStrictEqual([]);
  });

  test("reply-matter-group-no-sender-fails-closed: a multi-person item with no explicit sender leaves people empty", () => {
    expect(
      peopleOf(
        openReply(1, [], { item: { people: ["person:kai", "person:sam"] } })
      )
    ).toStrictEqual([]);
  });
});

test("reply-matter-key-bound-to-chat: a reply key naming another chat than its message's is refused", () => {
  expect(
    openReply(1, [], { matterKey: "reply:!synthOtherChat" })
  ).toMatchObject({
    rejection: { reason: "reply_outside_its_chat" },
  });
});

test("reply-matter-people-only-for-replies: another matter the model names no one on stays with no one", () => {
  expect(peopleOf(openReply(1, [], { matterKey: "confirm:kai" }))).toEqual([]);
});

test("reply-matter-one-per-network: the same chat key on another network is another matter", () => {
  const first = draftsOf(openReply(1));
  const other = matterNowFixture({
    at: AT,
    delivery: "private",
    evidence: "strong",
    goal: "Avery answers Kai about tomorrow",
    id: "matter_0000000000e1",
    impact: "low",
    matterKey: `reply:${CHAT}`,
    people: ["person:kai"],
    primary: {
      at: AT,
      channel: "whatsapp",
      quote: "free tomorrow?",
      ref: "msg:whatsapp|elsewhere",
    },
    steps: [],
    title: "Reply to Kai",
  });
  expect(draftsOf(openReply(2, [other])).matterId).not.toBe(other.id);
  expect(draftsOf(openReply(2, [other])).matterId).not.toBe(first.matterId);
});

test("reply-matter-people-are-writers: a reply matter involves who wrote its message, whoever the model names", () => {
  expect(peopleOf(openReply(1, [], { people: ["person:sam"] }))).toEqual([
    "person:kai",
  ]);
});

test("reply-matter-all-sources-in-chat: a reply matter citing a read message from outside the batch is refused", () => {
  expect(
    openReply(1, [], {
      extra: {
        at: AT,
        quote: "see you at the station tomorrow",
        ref: "msg:whatsapp|whatsapp:elsewhere/3",
      },
    })
  ).toMatchObject({
    rejection: { reason: "reply_outside_its_chat" },
  });
});

describe("reply matter writers and key", () => {
  test("reply-matter-unknown-writer: an unresolved sender is nobody on the matter, never a broken person ref", () => {
    expect(
      peopleOf(openReply(1, [], { item: { people: ["unknown:Kai"] } }))
    ).toEqual([]);
  });

  test("reply-matter-key-stays: a revision moving a reply matter to another key is refused", () => {
    const first = draftsOf(openReply(1));
    const existing = matterNowFixture({
      at: AT,
      delivery: "private",
      evidence: "strong",
      goal: "Avery answers Kai about tomorrow",
      id: first.matterId,
      impact: "low",
      matterKey: `reply:${CHAT}`,
      people: ["person:kai"],
      primary: {
        at: AT,
        channel: "line",
        quote: "free tomorrow?",
        ref: sourceOf(1).ref,
      },
      steps: [],
      title: "Reply to Kai",
    });
    expect(
      buildObserverAction(
        ObserverAction.parse({
          action: "revise",
          id: first.matterId,
          matterKey: "confirm:kai",
          sources: [sourceOf(1)],
        }),
        {
          at: AT,
          byId: new Map([[existing.id, existing]]),
          items: [itemOf(1)],
          lookup: [existing],
          nowMs: Date.parse(AT),
          policyHashOf: () => "test-policy",
          readInRun: new Map([[sourceOf(1).ref, { text: "free tomorrow?" }]]),
          roundNotes: new Map(),
        }
      )
    ).toMatchObject({ rejection: { reason: "reply_key_changed" } });
  });
});

describe("an answer's form", () => {
  test("observer-long-quote-kept: a quote longer than a source may hold is cut, never the matter refused", async () => {
    const text = `Kai: ${"could you send the papers before Friday? ".repeat(PAST_A_QUOTE)}`;
    const action = {
      action: "open",
      evidence: "strong",
      goal: "Avery answers Kai about the papers",
      impact: "low",
      matterKey: `reply:${CHAT}`,
      sources: [{ ...sourceOf(1), quote: text }],
      title: "Reply to Kai",
      watch: {
        expects: "Avery answers Kai",
        since: AT,
        triggers: [{ chat: CHAT, from_me: true }],
      },
    };
    const res = await observeMatter(
      { items: [{ ...itemOf(1), text }], matters: [] },
      {
        ask: () => Promise.resolve({ actions: [action] }),
        now: new Date(AT),
        readers: defaultObserverReaders(new Date(AT), () => []),
      }
    );
    expect(res.rejected).toEqual([]);
    expect(res.applied).toHaveLength(1);
    expect(text).toStartWith(res.applied[0]?.primary.quote ?? "nothing");
  });

  test("observer-unread-quote-refused: a long quote the message doesn't hold is still refused", async () => {
    const res = await observeMatter(
      { items: [itemOf(1)], matters: [] },
      {
        ask: () =>
          Promise.resolve({
            actions: [
              {
                action: "open",
                evidence: "strong",
                goal: "Avery answers Kai",
                impact: "low",
                matterKey: `reply:${CHAT}`,
                sources: [
                  {
                    ...sourceOf(1),
                    quote: "invented words ".repeat(PAST_A_QUOTE),
                  },
                ],
                title: "Reply to Kai",
              },
            ],
          }),
        now: new Date(AT),
        readers: defaultObserverReaders(new Date(AT), () => []),
      }
    );
    expect(res.applied).toEqual([]);
  });
});

describe("reply matter observer context", () => {
  test("reply-matter-observer-context: observeMatter passes standing instructions and enriches chatState from readers", async () => {
    let seen: unknown;
    await observeMatter(
      { items: [itemOf(1)], matters: [] },
      {
        ask: (payload) => {
          seen = payload;
          return Promise.resolve({ actions: [] });
        },
        instructions: "Always draft for chat !synthChatKai even if muted.",
        now: new Date(AT),
        readers: defaultObserverReaders(
          new Date(AT),
          () => [],
          () => ({ muted: true })
        ),
      }
    );
    expect(seen).toMatchObject({
      instructions: "Always draft for chat !synthChatKai even if muted.",
      items: [{ chatState: { muted: true } }],
    });
  });
});

describe("a reply matter reaches the log", () => {
  for (const chat of ["33600000112@s.whatsapp.net", "95000000000112@lid"]) {
    test(`reply-key-phone-number-written: the number in a chat's key (${chat}) is never taken for a number its message doesn't hold`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "life-reply-written-"));
      const item: MatterBatchItem = {
        ...itemOf(1),
        channel: "whatsapp",
        chat,
        ref: `msg:whatsapp|whatsapp:${chat}/1`,
      };
      const open = (title: string) => ({
        action: "open",
        evidence: "strong",
        goal: "Avery answers Kai about tomorrow",
        impact: "low",
        matterKey: `reply:${chat}`,
        sources: [{ ...sourceOf(1), ref: item.ref }],
        title,
        watch: answerWatchOf(chat),
      });
      const write = async (title: string) =>
        await screenChunk([item], join(dir, "matter-log.jsonl"), (r) => r, {
          now: new Date(AT),
          observerAsk: () => Promise.resolve({ actions: [open(title)] }),
          readers: defaultObserverReaders(new Date(AT), () => []),
        });
      try {
        // A number Life made up is still refused.
        expect((await write("Pay Kai 48,210 baht")).applied).toBe(0);
        expect((await write("Reply to Kai")).applied).toBe(1);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    });
  }
});
