import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, MIN } from "../../core/clock";
import type { Deletions } from "../../memory/corrections/deletions";
import { cutOf, NO_DELETIONS } from "../../memory/corrections/deletions";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import type { SourceEvent } from "../../records/source";
import { writtenContactKeyOf } from "../../sources/contacts/contacts";
import {
  fakeMessaging,
  fakePeople,
  isBridgedIdAfter,
} from "../../test-data/messaging-fake";
import * as voiceServerCall from "../../voice-server/voice-server-call";
import { OWNER_CHANGES } from "../health/owner-changes";
import type { ChatReadDeps, MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import { CHAT_MARKS, CHAT_READ_THROUGH } from "./chat-marks";
import type { CallSource } from "./chat-page";
import { chatLanguagesOf, chatPageReader } from "./chat-page";
import { pageDraftsOf } from "./chat-page-drafts";

// Chat pages (host/messaging/chat-page.ts): made-up chats, calls and people.

const NOW = Date.UTC(2026, 11, 9, 12);
const at = (minutes: number): string =>
  new Date(NOW - DAY + minutes * MIN).toISOString();

const IM = "+33600000000";
const MAIL = "ben@example.com";
const WA = "33600000001@s.whatsapp.net";
const LINE = "!abc:life.local";
const imId = (n: number): string => `imessage:guid-${n}`;
const waId = (n: number): string => `whatsapp:${WA}/3EB0A${n}`;
const lineId = (n: number): string => `line:${LINE}/4821${n}`;

let im: ReturnType<typeof fakeMessaging>;
let wa: ReturnType<typeof fakeMessaging>;
let line: ReturnType<typeof fakeMessaging>;
let calls: SourceEvent[];
let deletions: Deletions;

const phoneCall = (
  n: number,
  minutes: number,
  handle: string
): SourceEvent => ({
  at: at(minutes),
  chat: handle,
  fromMe: false,
  id: `phone:${handle}/call-${n}`,
  phoneCall: { seconds: n === 0 ? 0 : 60, video: false },
  sender: handle,
  source: "phone",
  text: "",
});
/** Phone & FaceTime as `phoneSource.callsWith` reads it: its raw handles keyed by their contact key. */
const callSources = (): CallSource[] => [
  {
    callsWith: (keys, since, before) =>
      calls.filter(
        (c) =>
          keys.includes(writtenContactKeyOf(c.chat, true) ?? "") &&
          c.at >= since.toISOString() &&
          c.at < before.toISOString()
      ),
    name: "phone",
  },
];

const sources = (): MessagingSource[] => [
  {
    hasPhoneHandles: true,
    label: "Messages",
    messaging: im.reads,
    name: "imessage",
  },
  { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" },
  { label: "LINE", messaging: line.reads, name: "line" },
];
const deps: ChatReadDeps = {
  cards: (): never[] => [],
  chatPictures: () => ({}),
  ownerRequestsStamp: (): string => "d",
  deletions: () => deletions,
  fileTexts: () =>
    new Map([["f-voice", { durationMs: 12_345, text: "meet at Joe's bar" }]]),
  handlePictures: () => ({}),
  now: () => new Date(NOW),
  people: () =>
    Promise.resolve(
      fakePeople(
        {
          "+33600000001": "person:ben",
          [IM]: "person:ben",
          [MAIL]: "person:ben",
        },
        { "person:ben": { name: "Ben", picture: "p_ben" } }
      )
    ),
  peopleStamp: (): string => "s",
  sources,
  sync: (_after, names) => ({
    moved: [],
    reach: new Map(names.map((n) => [n, { state: "unknown" as const }])),
    seq: 0,
  }),
};
const read = () => chatPageReader(chatFoldReader(deps), callSources);
type Page = Awaited<ReturnType<ReturnType<typeof read>>>;

beforeEach((): void => {
  im = fakeMessaging([
    { chat: IM, members: [IM] },
    { chat: MAIL, members: [MAIL] },
  ]);
  wa = fakeMessaging([{ chat: WA, members: ["+33600000001"] }]);
  line = fakeMessaging([{ chat: LINE, isGroup: true, members: ["@a", "@b"] }]);
  calls = [];
  deletions = NO_DELETIONS;
});
afterEach((): void => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

/** Every message id of a chat, read page by page with `before`. */
async function pagedIds(
  page: ReturnType<typeof read>,
  ask: { chat?: string; person?: string },
  limit: number
): Promise<string[]> {
  const ids: string[] = [];
  let before: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const p: Page = await page({ ...ask, before, limit });
    ids.push(...p.messages.map((m) => m.id));
    before = p.earlier;
    if (before === null || before === "") {
      return ids;
    }
  }
  throw new Error("never ended");
}

test("group headers use the roster including silent members and distinguish participant pictures", async () => {
  line.add(LINE, { at: at(1), id: lineId(0), sender: "@a" });
  const group = { chat: `chat:line|${LINE}` };
  const page = (photo: boolean) =>
    chatPageReader(
      chatFoldReader({
        ...deps,
        chatPictures: () => (photo ? { [group.chat]: "p_group" } : {}),
        people: () =>
          Promise.resolve(
            fakePeople(
              { "@a": "person:ash", "@b": "person:bea" },
              {
                "person:ash": { name: "Ash", picture: "p_ash" },
                "person:bea": { name: "Bea" },
              }
            )
          ),
      }),
      callSources
    )(group);
  expect((await page(false)).chat).toMatchObject({
    memberNames: ["Ash", "Bea"],
    participants: [
      {
        kind: "person",
        name: "Ash",
        picture: { id: "p_ash" },
        ref: "person:ash",
      },
      { kind: "person", name: "Bea", ref: "person:bea" },
    ],
    picture: { stack: ["p_ash"] },
  });
  expect((await page(true)).chat.picture).toEqual({ id: "p_group" });
});

test("group headers omit raw WhatsApp JIDs, LIDs, and numeric IDs and deduplicate resolved names", async () => {
  const groupJid = "120363000000000001@g.us";
  wa = fakeMessaging([
    {
      chat: groupJid,
      isGroup: true,
      members: [
        "120363000000000002@g.us",
        "1785000001@g.us",
        "+33600000002",
        "27470000000001@lid",
        "27470000000001",
        "33600000009@s.whatsapp.net",
      ],
    },
  ]);
  wa.add(groupJid, { at: at(1), id: waId(10), sender: "+33600000002" });
  const opened = await chatPageReader(
    chatFoldReader({
      ...deps,
      people: () =>
        Promise.resolve(
          fakePeople(
            {
              "+33600000002": "person:sora",
              "27470000000001@lid": "person:sora",
            },
            { "person:sora": { name: "Sora" } }
          )
        ),
    }),
    callSources
  )({ chat: `chat:whatsapp|${groupJid}` });
  expect(opened.chat).toMatchObject({
    isGroup: true,
    memberNames: ["Sora"],
    participants: [{ kind: "person", name: "Sora", ref: "person:sora" }],
  });
});

test("chat-ids-are-read-refs: a page's ids, readThrough, replyTo and around name messages as read gives them", async (): Promise<void> => {
  line.add(LINE, { at: at(1), id: lineId(0), sender: "@a", text: "photo" });
  line.add(LINE, {
    at: at(2),
    id: lineId(1),
    replyTo: lineId(0),
    sender: "@b",
  });
  wa.add(WA, { at: at(3), id: waId(1), sender: "+33600000001" });
  wa.add(WA, { at: at(4), fromMe: true, id: waId(2), sender: "me" });
  wa.through(WA, {
    delivered: waId(2),
    mine: { at: at(3), id: waId(1) },
    theirs: waId(2),
    unread: 0,
  });
  im.add(IM, { at: at(5), id: imId(1), sender: IM });
  const page = read();
  const lineAnswer = await page({ chat: `chat:line|${LINE}` });
  expect(lineAnswer.messages.map((m) => m.id)).toStrictEqual([
    `msg:line|${lineId(1)}`,
    `msg:line|${lineId(0)}`,
  ]);
  expect(lineAnswer.messages[0]?.replyTo).toStrictEqual({
    id: `msg:line|${lineId(0)}`,
    kind: "text",
    preview: "photo",
    senderName: null,
  });
  const waAnswer = await page({ chat: `chat:whatsapp|${WA}` });
  expect(waAnswer.messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(2)}`,
    `msg:whatsapp|${waId(1)}`,
  ]);
  expect(waAnswer.readThrough).toStrictEqual({
    delivered: `msg:whatsapp|${waId(2)}`,
    mine: `msg:whatsapp|${waId(1)}`,
    theirs: `msg:whatsapp|${waId(2)}`,
  });
  const around = await page({
    around: `msg:whatsapp|${waId(1)}`,
    chat: `chat:whatsapp|${WA}`,
    limit: 1,
  });
  expect(around.messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(1)}`,
  ]);
  expect(around.later).not.toBeNull();
  const aroundNewest = await page({
    around: `msg:whatsapp|${waId(2)}`,
    chat: `chat:whatsapp|${WA}`,
    limit: 1,
  });
  expect(aroundNewest.messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(2)}`,
  ]);
  expect(aroundNewest.later).toBeNull();
  await expect(
    page({ around: `msg:imessage|${imId(1)}`, chat: `chat:whatsapp|${WA}` })
  ).rejects.toThrow("is not a message of this chat");
  // A cursor that is not one the page gave is refused, never read as-is.
  await expect(
    page({
      before: Buffer.from('{"at":1}').toString("base64url"),
      chat: `chat:whatsapp|${WA}`,
    })
  ).rejects.toThrow("bad cursor");
  const imAnswer = await page({ chat: `chat:imessage|${IM}` });
  expect(imAnswer.messages.map((m) => m.id)).toStrictEqual([
    `msg:imessage|${imId(1)}`,
  ]);
});

test("message-link-opens-chat: `around` alone reads the chat holding the message, by its id or, for iMessage, its source's lookup", async (): Promise<void> => {
  wa.add(WA, { at: at(3), id: waId(1), sender: "+33600000001" });
  im.add(IM, { at: at(5), id: imId(1), sender: IM });
  im.reads.chatOfMessage = (id) => (id === imId(1) ? IM : undefined);
  const page = read();
  for (const [source, chat, id] of [
    ["whatsapp", WA, waId(1)],
    ["imessage", IM, imId(1)],
  ]) {
    const around = `msg:${source}|${id}`;
    const answer = await page({ around });
    expect(answer.chat.ref).toBe(`chat:${source}|${chat}`);
    expect(answer.messages.map((m) => m.id)).toStrictEqual([around]);
  }
  await expect(page({ around: `msg:imessage|${imId(2)}` })).rejects.toThrow(
    "no chat Messaging lists"
  );
});

test("chat-read-applies-deletions (page): gone messages leave, cuts blank, a reply to a gone one says so, a file goes alone, paging holds", async (): Promise<void> => {
  for (const n of [1, 2, 3, 4, 5]) {
    wa.add(WA, {
      at: at(n),
      files:
        n === 5
          ? [
              {
                kind: "photo",
                mime: "image/jpeg",
                name: "a.jpg",
                present: true,
                ref: "f-a",
              },
              {
                kind: "photo",
                mime: "image/jpeg",
                name: "b.jpg",
                present: true,
                ref: "f-b",
              },
            ]
          : [],
      id: waId(n),
      replyTo: n === 4 ? waId(1) : null,
      sender: "+33600000001",
      text: n === 3 ? "ok, Joe's bar" : `message ${n}`,
    });
  }
  const gone = `msg:whatsapp|${waId(1)}`;
  const cut = `msg:whatsapp|${waId(3)}`;
  deletions = {
    ...NO_DELETIONS,
    cuts: new Map([[cut, [cutOf(cut, "ok, Joe's bar", 4, 9)]]]),
    refs: new Set([gone, `msg:whatsapp|${waId(2)}`, "file:f-a"]),
  };
  const page = read();
  const all = await page({ chat: `chat:whatsapp|${WA}` });
  expect(all.messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(5)}`,
    `msg:whatsapp|${waId(4)}`,
    cut,
  ]);
  expect(all.messages[2]?.text).not.toContain("Joe");
  expect(all.messages.map((m) => m.cut)).toStrictEqual([false, false, true]);
  expect(all.messages[1]?.replyTo).toStrictEqual({ gone: true, id: gone });
  expect(all.messages[0]?.files.map((f) => f.part)).toStrictEqual([
    { file: 1 },
  ]);
  // A page whose rows are all deleted still gives a cursor that reaches the rows before.
  const first = await page({ chat: `chat:whatsapp|${WA}`, limit: 2 });
  const second = await page({
    before: first.earlier,
    chat: `chat:whatsapp|${WA}`,
    limit: 2,
  });
  expect(second.messages.map((m) => m.id)).toStrictEqual([cut]);
  expect(second.earlier).not.toBeNull();
  const third = await page({
    before: second.earlier,
    chat: `chat:whatsapp|${WA}`,
    limit: 2,
  });
  expect(third.messages).toStrictEqual([]);
  expect(third.isStart).toBe(true);
});

test("voice-note-duration-before-play, chat-read-applies-deletions (voice): a voice note shows its transcript until he cuts its message, then none", async (): Promise<void> => {
  for (const n of [1, 2]) {
    wa.add(WA, {
      at: at(n),
      files: [
        {
          kind: "voice",
          mime: "audio/ogg",
          name: "note.ogg",
          present: true,
          ref: "f-voice",
        },
      ],
      id: waId(n),
      kind: "voice",
      sender: "+33600000001",
      text: "",
    });
  }
  const cut = `msg:whatsapp|${waId(1)}`;
  deletions = {
    ...NO_DELETIONS,
    cuts: new Map([[cut, [cutOf(cut, "meet at Joe's bar", 8, 17)]]]),
  };
  const { messages } = await read()({ chat: `chat:whatsapp|${WA}` });
  expect(messages.map((m) => m.voice?.durationMs)).toStrictEqual([
    12_345,
    null,
  ]);
  expect(messages.map((m) => [m.id, m.voice?.transcript])).toStrictEqual([
    [`msg:whatsapp|${waId(2)}`, "meet at Joe's bar"],
    [cut, null],
  ]);
});

test("chat-page-call-line: a Phone call from +33 6 00 00 00 00 lands by its time in the iMessage chat +33600000000; an email chat gets none", async (): Promise<void> => {
  for (const n of [0, 2, 4]) {
    im.add(IM, { at: at(n * 10), id: imId(n), sender: IM });
  }
  im.add(MAIL, { at: at(15), id: imId(9), sender: MAIL });
  calls = [
    phoneCall(1, 10, "+33 6 00 00 00 00"),
    phoneCall(0, 30, "06 00 00 00 00"),
  ];
  const page = read();
  const answer = await page({ chat: `chat:imessage|${IM}` });
  expect(answer.messages.map((m) => [m.id, m.kind])).toStrictEqual([
    [`msg:imessage|${imId(4)}`, "text"],
    ["msg:phone|phone:06 00 00 00 00/call-0", "call"],
    [`msg:imessage|${imId(2)}`, "text"],
    ["msg:phone|phone:+33 6 00 00 00 00/call-1", "call"],
    [`msg:imessage|${imId(0)}`, "text"],
  ]);
  expect(answer.messages[1]?.call).toStrictEqual({
    missed: true,
    seconds: 0,
    video: false,
  });
  expect(answer.isStart).toBe(true);
  // Paged two at a time across both streams with one cursor: no gap, no duplicate.
  expect(
    await pagedIds(page, { chat: `chat:imessage|${IM}` }, 2)
  ).toStrictEqual(answer.messages.map((m) => m.id));
  // `after` reads forward from a cursor, across both streams.
  const second = await page({
    after: (await page({ chat: `chat:imessage|${IM}`, limit: 3 })).earlier,
    chat: `chat:imessage|${IM}`,
    limit: 3,
  });
  expect(second.messages.map((m) => m.id)).toStrictEqual(
    answer.messages.slice(0, 2).map((m) => m.id)
  );
  expect(second.later).toBeNull();
  expect(second.resume).not.toBeNull();
  const mail = await page({ chat: `chat:imessage|${MAIL}` });
  expect(
    mail.messages.map(
      (
        m
      ):
        | "link"
        | "file"
        | "voice"
        | "text"
        | "system"
        | "video"
        | "photo"
        | "call"
        | "gif"
        | "sticker" => m.kind
    )
  ).toStrictEqual(["text"]);
});

test("rows in one millisecond, a message and a call, page with no gap or duplicate", async (): Promise<void> => {
  for (const n of [1, 2, 3]) {
    im.add(IM, { at: at(5), id: imId(n), sender: IM });
  }
  calls = [phoneCall(1, 5, IM)];
  const page = read();
  const whole = (await page({ chat: `chat:imessage|${IM}` })).messages.map(
    (m) => m.id
  );
  expect(whole).toHaveLength(4);
  const paged = await Promise.all(
    [1, 2, 3].map((limit) =>
      pagedIds(page, { chat: `chat:imessage|${IM}` }, limit)
    )
  );
  expect(paged).toStrictEqual([whole, whole, whole]);
});

test("a bridged page with two rows in one millisecond pages with no gap or duplicate (stream compared as a number)", async (): Promise<void> => {
  line = fakeMessaging(
    [{ chat: LINE, isGroup: true, members: ["@a", "@b"] }],
    isBridgedIdAfter
  );
  const id = (n: number): string => `line:${LINE}/${n}`;
  line.add(LINE, { at: at(1), id: id(8), sender: "@a" });
  line.add(LINE, { at: at(2), id: id(9), sender: "@a" });
  line.add(LINE, { at: at(2), id: id(10), sender: "@b" });
  const page = read();
  const newest = [10, 9, 8].map((n) => `msg:line|${id(n)}`);
  expect(
    (await page({ chat: `chat:line|${LINE}` })).messages.map((m) => m.id)
  ).toStrictEqual(newest);
  expect(await pagedIds(page, { chat: `chat:line|${LINE}` }, 2)).toStrictEqual(
    newest
  );
});

test("a merged page reads one person's chats newest first, its calls once, each member with its own unread, newest and read point", async (): Promise<void> => {
  im.add(IM, { at: at(1), id: imId(1), sender: IM });
  wa.add(WA, { at: at(2), id: waId(1), sender: "+33600000001" });
  im.add(IM, { at: at(3), id: imId(2), sender: IM });
  wa.add(WA, { at: at(4), fromMe: true, id: waId(2), sender: "me" });
  calls = [phoneCall(1, 2.5, IM)];
  wa.through(WA, { mine: { at: at(2), id: waId(1) }, unread: 0 });
  im.through(IM, { unread: 2 });
  const page = read();
  const answer = await page({ person: "person:ben" });
  expect(answer.messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(2)}`,
    `msg:imessage|${imId(2)}`,
    `msg:phone|phone:${IM}/call-1`,
    `msg:whatsapp|${waId(1)}`,
    `msg:imessage|${imId(1)}`,
  ]);
  expect(answer.chat.ref).toBeNull();
  expect(answer.chat.name).toBe("Ben");
  expect("merged" in answer.chat && answer.chat.merged).toMatchObject([
    {
      last: { at: at(4), id: `msg:whatsapp|${waId(2)}` },
      lastIncoming: { at: at(2), id: `msg:whatsapp|${waId(1)}` },
      mine: `msg:whatsapp|${waId(1)}`,
      ref: `chat:whatsapp|${WA}`,
      unread: 0,
    },
    {
      last: { at: at(3), id: `msg:imessage|${imId(2)}` },
      lastIncoming: { at: at(3), id: `msg:imessage|${imId(2)}` },
      mine: null,
      ref: `chat:imessage|${IM}`,
      unread: 2,
    },
  ]);
  const ids = answer.messages.map((m) => m.id);
  const paged = await Promise.all(
    [1, 2, 3].map((limit) => pagedIds(page, { person: "person:ben" }, limit))
  );
  expect(paged).toStrictEqual([ids, ids, ids]);
});

test("merged-page-ticks: each network's messages keep their ticks on a merged page, and on a page around an old one", async (): Promise<void> => {
  for (const n of [1, 2, 3]) {
    wa.add(WA, { at: at(n), fromMe: true, id: waId(n), sender: "me" });
  }
  im.add(IM, {
    at: at(4),
    delivery: "read",
    fromMe: true,
    id: imId(1),
    sender: "me",
  });
  wa.through(WA, { delivered: waId(2), theirs: waId(1) });
  const ticksOf = (p: Page) => p.messages.map((m) => m.delivery);
  expect(ticksOf(await read()({ person: "person:ben" }))).toStrictEqual([
    "read",
    null,
    "delivered",
    "read",
  ]);
  // The bound is a message the page doesn't hold.
  wa.through(WA, { theirs: waId(3) });
  const around = await read()({
    around: `msg:whatsapp|${waId(1)}`,
    chat: `chat:whatsapp|${WA}`,
    limit: 1,
  });
  expect(ticksOf(around)).toStrictEqual(["read"]);
});

test("person-languages-list: a chat's languages are a person's own list, or each member's first by count; none known, none", (): void => {
  const people = fakePeople(
    {},
    {
      "person:ann": { languages: ["th", "en"], name: "Ann" },
      "person:ben": { languages: ["fr"], name: "Ben" },
      "person:cid": { languages: ["th"], name: "Cid" },
      "person:dan": { name: "Dan" },
    }
  );
  expect(chatLanguagesOf(people, ["person:ann"])).toStrictEqual(["th", "en"]);
  expect(
    chatLanguagesOf(people, ["person:ben", "person:ann", "person:cid", null])
  ).toStrictEqual(["th", "fr"]);
  expect(chatLanguagesOf(people, ["person:dan"])).toStrictEqual([]);
});

test("page-deletion-after-fold: a deletion between pages hides its message on the same reader", async (): Promise<void> => {
  wa.add(WA, { at: at(1), id: waId(1), text: "first" });
  wa.add(WA, { at: at(2), id: waId(2), text: "second" });
  const page = read();
  const chat = `chat:whatsapp|${WA}`;
  const removed = `msg:whatsapp|${waId(2)}`;
  expect((await page({ chat })).messages.map((m) => m.id)).toContain(removed);
  deletions = { ...NO_DELETIONS, refs: new Set([removed]) };
  expect((await page({ chat })).messages.map((m) => m.id)).toStrictEqual([
    `msg:whatsapp|${waId(1)}`,
  ]);
});

describe("chat-page-guessed-recipient", () => {
  it("a draft to someone Life only guesses says so on the page, as on its card; a known one does not", async (): Promise<void> => {
    wa.add(WA, { at: at(1), id: waId(1), sender: "+33600000001" });
    const card: SubmittedRequestForOwner = {
      id: "dec_000000000011",
      asker: "agent_service",
      at: at(1),
      kind: "asked",
      context: "Dinner",
      deadline: new Date(NOW + DAY).toISOString(),
      links: [],
      onSilence: "wait",
      draft: { channel: "whatsapp", chat: WA, text: "Yes", to: "Ben" },
      options: [{ id: "send", label: "Send", outgoing: true }],
      question: "Send this?",
      title: "Dinner",
      schemaVersion: OWNER_REQUESTS_VERSION,
      state: "open",
    };
    const draftsWith = async (
      isGuess: boolean
    ): Promise<{ isRecipientGuessed: boolean; requestForOwner: string }[]> =>
      (
        await chatPageReader(
          chatFoldReader({
            ...deps,
            cards: (): SubmittedRequestForOwner[] => [card],
            people: () =>
              Promise.resolve(
                fakePeople(
                  { "+33600000001": "person:ben" },
                  { "person:ben": { isGuess, name: "Ben" } }
                )
              ),
          }),
          callSources
        )({ chat: `chat:whatsapp|${WA}` })
      ).drafts;
    expect(await draftsWith(true)).toMatchObject([
      { isRecipientGuessed: true, requestForOwner: card.id },
    ]);
    expect(await draftsWith(false)).toMatchObject([
      { isRecipientGuessed: false, requestForOwner: card.id },
    ]);
  });
});

// Case `quote-says-who-he-knows`: a quote named someone by their own nickname there, over messages under their real name.
test("a quote names who wrote it as Life knows them", async (): Promise<void> => {
  wa.add(WA, {
    at: at(1),
    id: waId(1),
    sender: "+33600000001",
    senderName: "✿",
  });
  wa.add(WA, { at: at(2), fromMe: true, id: waId(2), replyTo: waId(1) });
  const page = await read()({ chat: `chat:whatsapp|${WA}` });
  expect(page.messages[0]?.replyTo).toMatchObject({ senderName: "Ben" });
});

// Regression (ios-screens audit #7): the chat page's copy of a card said nothing of a debt, the card page did.
test("a draft card that asks him to pay says so on the page, as on its card", async (): Promise<void> => {
  wa.add(WA, { at: at(1), id: waId(1), sender: "+33600000001" });
  const card: SubmittedRequestForOwner = {
    id: "dec_000000000012",
    asker: "agent_service",
    at: at(1),
    kind: "asked",
    context: "Rent",
    deadline: new Date(NOW + DAY).toISOString(),
    links: [],
    needs: [{ currency: "EUR", kind: "amount", value: 120 }],
    onSilence: "wait",
    draft: { channel: "whatsapp", chat: WA, text: "Paid", to: "Ben" },
    options: [{ id: "send", label: "Send", outgoing: true }],
    question: "Send this?",
    title: "Rent",
    schemaVersion: OWNER_REQUESTS_VERSION,
    state: "open",
  };
  const drafts = async (c: SubmittedRequestForOwner) =>
    (
      await chatPageReader(
        chatFoldReader({ ...deps, cards: () => [c] }),
        callSources
      )({ chat: `chat:whatsapp|${WA}` })
    ).drafts;
  expect(await drafts(card)).toMatchObject([{ isPayment: true }]);
  expect(
    await drafts({ ...card, doneSeenBy: "payment", needs: undefined })
  ).toMatchObject([{ isPayment: false }]);
  expect(await drafts({ ...card, needs: undefined })).toMatchObject([
    { isPayment: false },
  ]);
  // QR-only cards stay `isPayment: false`, matching iOS/Android `RequestForOwner.isPayment` (`amount` or `account`).
  const fold = await chatFoldReader({ ...deps, cards: () => [] })();
  const qrDrafts = await pageDraftsOf(
    {
      ...fold,
      cards: new Map([
        [
          `chat:whatsapp|${WA}`,
          [{ ...card, needs: [{ kind: "qr", source: "Invoice QR" }] }],
        ],
      ]),
    },
    [{ ref: `chat:whatsapp|${WA}` }]
  );
  expect(qrDrafts).toMatchObject([{ isPayment: false }]);
});

describe("draft approval on merged conversations", () => {
  it("shows the card whole, with the one chat it names", async () => {
    im.add(IM, { at: at(2), id: imId(2), sender: IM });
    wa.add(WA, { at: at(1), id: waId(1), sender: "+33600000001" });
    const card: SubmittedRequestForOwner = {
      id: "dec_000000000010",
      asker: "agent_service",
      at: at(1),
      kind: "asked",
      context: "Dinner",
      deadline: new Date(NOW + DAY).toISOString(),
      links: [],
      onSilence: "wait",
      draft: { channel: "whatsapp", chat: WA, text: "Yes", to: "Ben" },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this?",
      title: "Dinner",
      schemaVersion: OWNER_REQUESTS_VERSION,
      state: "open",
    };
    const page = chatPageReader(
      chatFoldReader({
        ...deps,
        cards: (): SubmittedRequestForOwner[] => [card],
      }),
      callSources
    );
    const merged = await page({ person: "person:ben" });
    expect(merged.chat).toMatchObject({
      sendVia: [`chat:imessage|${IM}`, `chat:whatsapp|${WA}`],
    });
    // The card names its one chat: a send goes there, whichever network the person page sends through next.
    expect(merged.drafts).toMatchObject([
      { draft: { channel: "whatsapp", chat: WA }, requestForOwner: card.id },
    ]);
  });
});

test("voice-note-state-says-why: still to come, heard with nothing said, never hearable, not on this Mac and too old are five states", async (): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "voice-state-"));
  const path = join(dir, "note.m4a");
  writeFileSync(path, "not audio");
  const missing = spyOn(voiceServerCall, "voiceServerMissing");
  setSystemTime(NOW);
  try {
    const add = (n: number, sentAt: string, ref: string, file?: string) =>
      wa.add(WA, {
        at: sentAt,
        files: [
          { kind: "voice", mime: "audio/mp4", path: file, present: true, ref },
        ],
        id: waId(n),
        kind: "voice",
        sender: "+33600000001",
        text: "",
      });
    add(1, new Date(NOW - 30 * DAY).toISOString(), "f-old", path);
    add(2, at(2), "f-gone", join(dir, "gone.m4a"));
    add(3, at(3), "f-broken", path);
    add(4, at(4), "f-silent", path);
    add(5, at(5), "f-new", path);
    const readPage = chatPageReader(
      chatFoldReader({
        ...deps,
        fileTexts: () =>
          new Map([
            ["f-broken", {}],
            ["f-silent", { durationMs: 2000 }],
          ]),
      }),
      callSources
    );
    const states = async () =>
      (await readPage({ chat: `chat:whatsapp|${WA}` })).messages.map(
        (m) => m.voice?.state
      );
    missing.mockReturnValue(undefined);
    expect(await states()).toStrictEqual([
      "pending",
      "no_speech",
      "failed",
      "unavailable",
      "not_transcribed",
    ]);
    // No voice server set up: nothing will hear it, so nothing says it is on its way.
    missing.mockReturnValue("voice server not set up");
    expect((await states())[0]).toBe("not_transcribed");
  } finally {
    setSystemTime();
    missing.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
});

test.skipIf(Bun.which("ffmpeg") === null)(
  "media-size-and-length-on-the-page: a note's length before it is heard, a video's and photo's size, no media file name; a document keeps its name",
  async (): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), "media-page-"));
    try {
      const make = (args: string[], out: string) =>
        Bun.$`ffmpeg -loglevel error -f lavfi -i ${args} ${out}`.quiet();
      const note = join(dir, "audioclip-1-2.mp4");
      const video = join(dir, "clip.mp4");
      const photo = join(dir, "photo.png");
      await make(["sine=d=2"], note);
      await make(["color=s=60x90:d=1"], video);
      await Bun.$`ffmpeg -loglevel error -i ${video} -frames:v 1 ${photo}`.quiet();
      const files = [
        { kind: "voice", mime: "audio/mp4", path: note },
        { kind: "video", mime: "video/mp4", path: video },
        { kind: "photo", mime: "image/png", path: photo },
        { kind: "file", mime: "application/pdf", path: join(dir, "a.pdf") },
      ] as const;
      for (const [n, f] of files.entries()) {
        wa.add(WA, {
          at: at(n),
          files: [
            { ...f, name: `name-${n}.bin`, present: true, ref: `f-media-${n}` },
          ],
          id: waId(n),
          kind: f.kind,
          sender: "+33600000001",
          text: "",
        });
      }
      const { messages } = await read()({ chat: `chat:whatsapp|${WA}` });
      const [pdf, shownPhoto, shownVideo, shownNote] = messages;
      expect(shownNote?.voice?.durationMs).toBeGreaterThan(1900);
      expect(shownNote?.voice?.durationMs).toBeLessThan(2200);
      for (const m of [shownVideo, shownPhoto]) {
        expect(m?.files[0]).toMatchObject({ height: 90, width: 60 });
      }
      expect(messages.map((m) => m.files[0]?.name)).toStrictEqual([
        "name-3.bin",
        undefined,
        undefined,
        undefined,
      ]);
      expect(pdf?.files[0]?.width).toBeUndefined();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);
