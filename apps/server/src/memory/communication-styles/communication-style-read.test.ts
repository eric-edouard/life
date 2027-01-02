import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import * as models from "../../models/llm";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { fakeMessaging } from "../../test-data/messaging-fake";
import type { ChatMessage, ChatSummary } from "../../wire/chat-message";
import type { MessageDraft, StoredDraft } from "../asks/draft";
import { cursorAt } from "../asks/draft";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { typedRequestOf } from "../owner-requests/request-submission";
import { sentDraftsOf } from "../owner-requests/sent-drafts";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import * as agentQuestions from "../owner-requests/submitted-requests";
import { chatRefOf } from "../refs/refs";
import { COMMUNICATION_STYLES, CORRECTIONS } from "../store/memory-paths";
import type { PeriodDeps } from "../units/changed-periods";
import * as sourcesModule from "../units/sources";
import {
  communicationStylePath,
  styleForChat,
} from "./communication-style-read";
import { makeCommunicationStyle } from "./communication-styles";
import {
  readChatStyles,
  readMailStyleNow,
  styleOrWant,
} from "./record-style-wants";
import type { StylePeople } from "./style-samples";
import { MIN_HIS_MESSAGES } from "./style-samples";
import { mailStyleRefOf, styleTargetOfChat } from "./style-targets";
import { readStyleWants, STYLE_WANTS } from "./style-wants";

/** The drafts Life sent, read through the cards' module so a test may stub `sentDraftsNow`. */
const SENT = { sentDrafts: (now?: Date) => agentQuestions.sentDraftsNow(now) };

// Communication styles in every draft (chats-tab spec §7.3, D39), on made-up chats and people: which style a draft
// takes, the want a read leaves, the refusal of an agent's draft without the style's digest, and what teaches a style.

const NOW = new Date("2026-12-09T09:00:00.000Z");
const OWNER_REQUEST_ID = /^dec_/;
const MAIL_STYLE_FILE = /\/mail-[0-9a-f]{8}\.json$/;
const DIGEST = /^[0-9a-f]{12}$/;
const GROUP = "120363@g.us";
const ONE = "166@s.whatsapp.net";
const MAI = "person:test-mai";

/** A made-up WhatsApp with one group and one 1:1, each holding `his` of his messages and 200 of theirs. */
let his: Record<string, number> = {};
function chatMessage(chat: string, i: number, fromMe: boolean): ChatMessage {
  return {
    at: new Date(NOW.getTime() - (300 - i) * 60_000).toISOString(),
    call: null,
    chat,
    deleted: null,
    delivery: null,
    edited: null,
    files: [],
    fromMe,
    id: `whatsapp:${chat}/${i}`,
    kind: "text",
    link: null,
    reactions: [],
    replyTo: null,
    sender: fromMe ? "me" : "+66800000001",
    senderName: null,
    sticker: null,
    text: fromMe ? `ok ${i}` : `hello ${i}`,
  };
}
const messaging: MessagingReads = {
  changed: (from) => ({ chats: [], messages: [], to: from }),
  chatList: (_since, _before, o) =>
    (o?.chats ?? []).map((chat): ChatSummary => ({
      chat,
      isGroup: chat === GROUP,
      last: chatMessage(chat, 0, false),
      lastIncoming: null,
      members:
        chat === GROUP ? ["+66800000001", "+66800000002"] : ["+66800000001"],
      name: chat === GROUP ? "Climbing group" : null,
      reactionsToHim: [],
    })),
  end: () => ({}),
  fileOf: () => undefined,
  page: (chat, _at, limit) =>
    Array.from({ length: 200 + (his[chat] ?? 0) }, (_, i) =>
      chatMessage(chat, i, i >= 200)
    )
      .toReversed()
      .slice(0, limit),
  readChatKeyOf: () => (chat) => chat,
  readThrough: () => new Map(),
  versions: () => [],
};
const whatsapp: Descriptor = {
  kind: "chat",
  label: "WhatsApp",
  messaging,
  name: "whatsapp",
  onMap: false,
  read: () => [],
  send: {
    block: () => Promise.resolve(undefined),
    holds: (chats: string[]) => chats,
    limitMs: () => 1000,
    people: () => 2,
    refusal: () => Promise.resolve(undefined),
    send: () => Promise.resolve([]),
    takes: () => ({
      edit: false,
      file: false,
      mentions: false,
      reaction: false,
      readReceipts: false,
      reply: false,
      typing: false,
      unsend: false,
    }),
  },
  silentAfter: 0,
};

const noneSent = () => new Set<string>();
const nobody = (): Promise<StylePeople> =>
  Promise.resolve({ paged: new Set(), resolve: () => undefined });
const maiPaged = (): Promise<StylePeople> =>
  Promise.resolve({ paged: new Set([MAI]), resolve: () => MAI });

beforeEach(() => {
  his = {};
  spyOn(sourcesModule, "enabledSources").mockReturnValue([whatsapp]);
});
afterEach(() => {
  rmSync(STYLE_WANTS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });
});

const writeStyle = (ref: string, text = "Short, lowercase.") =>
  Bun.write(
    communicationStylePath(ref),
    JSON.stringify({
      built: NOW.toISOString(),
      inputs: "a",
      lines: [{ kind: "chat", quotes: [], text, writer: "owner" }],
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: ref,
      schemaVersion: 2,
    })
  );

const cardWith = (draft: Partial<MessageDraft>) => ({
  context: "Mai asked about Friday.",
  deadline: new Date(NOW.getTime() + DAY).toISOString(),
  draft: {
    channel: "whatsapp",
    text: "ok friday works",
    to: "Climbing group",
    ...draft,
  },
  onSilence: null,
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { icon: "no", id: "no", label: "Don't send" },
  ],
  question: "Send this to the group?",
  recommended: "send",
  title: "Reply about Friday",
});
const intoChat =
  (chat: string) =>
  (asked: MessageDraft): Promise<StoredDraft> => {
    const { files: _files, ...rest } = asked;
    return Promise.resolve({
      ...rest,
      channel: asked.channel ?? "whatsapp",
      chat,
    });
  };

test("drafts-always-styled: a group and an unpaged 1:1 take a chat style, a paged 1:1 the person's; a missing style with writing is wanted once and refused 'being made', then asked with its digest", async () => {
  // A group's style is the chat's even when every member has a person style; a 1:1 the person's when paged.
  expect(await styleTargetOfChat(chatRefOf("whatsapp", GROUP), maiPaged)).toBe(
    chatRefOf("whatsapp", GROUP)
  );
  expect(await styleTargetOfChat(chatRefOf("whatsapp", ONE), maiPaged)).toBe(
    MAI
  );
  expect(await styleTargetOfChat(chatRefOf("whatsapp", ONE), nobody)).toBe(
    chatRefOf("whatsapp", ONE)
  );
  // Someone writing in another chat since the pass began never lends the group their style.
  const { add, reads } = fakeMessaging([
    { chat: GROUP, isGroup: true, members: ["ana", "bo"] },
    { chat: ONE, members: ["ana"] },
  ]);
  add(GROUP, { at: NOW.toISOString(), id: `whatsapp:${GROUP}/1` });
  add(ONE, {
    at: new Date(NOW.getTime() + DAY).toISOString(),
    id: `whatsapp:${ONE}/2`,
  });
  expect(
    await styleTargetOfChat(
      chatRefOf("whatsapp", GROUP),
      maiPaged,
      () => reads,
      new Date(NOW.getTime() + DAY / 2)
    )
  ).toBe(chatRefOf("whatsapp", GROUP));

  // Drafts submit directly without requiring a styleDigest echo, while readChatStyles still computes and surfaces style guidance.
  const ask = (over: Partial<MessageDraft> = {}) =>
    submitOwnerRequest("planner", cardWith(over), NOW, intoChat(GROUP));
  const asked = await ask();
  expect(asked.id).toMatch(OWNER_REQUEST_ID);
  await submitOwnerRequest("planner", { why: "test", withdraw: asked.id }, NOW);
  expect(readStyleWants()).toEqual([]);

  // Writing exists and no style: reading chat styles appends one want and reports "being made".
  his[GROUP] = MIN_HIS_MESSAGES;
  expect(
    await readChatStyles([chatRefOf("whatsapp", GROUP)], noneSent, NOW, nobody)
  ).toEqual([
    `The communication style of ${chatRefOf("whatsapp", GROUP)} (its communication style is being made):`,
  ]);
  expect(readStyleWants().map((w) => w.ref)).toEqual([
    chatRefOf("whatsapp", GROUP),
  ]);

  // Made (by the maker, under the lock): the read gives its digest, and drafts submit cleanly with or without styleDigest.
  rmSync(STYLE_WANTS, { force: true });
  await writeStyle(chatRefOf("whatsapp", GROUP));
  const style = styleForChat(chatRefOf("whatsapp", GROUP));
  if ("state" in style) {
    throw new Error("expected a style");
  }
  const [head] = await readChatStyles(
    [chatRefOf("whatsapp", GROUP)],
    noneSent,
    NOW,
    nobody
  );
  expect(head).toContain(`(styleDigest: ${style.digest})`);
  expect((await ask({ styleDigest: style.digest })).id).toMatch(
    OWNER_REQUEST_ID
  );

  // Both main session and typed cards submit without styleDigest refusal.
  expect(
    (await submitOwnerRequest(OWNER_ASKER, cardWith({}), NOW, intoChat(GROUP)))
      .id
  ).toMatch(OWNER_REQUEST_ID);
  const typed = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: { channel: "whatsapp", text: "on my way", to: GROUP },
        name: "Climbing group",
      },
      NOW
    ),
    NOW,
    intoChat(GROUP),
    { seenUpTo: cursorAt(NOW), typed: true }
  );
  expect(typed.id).toMatch(OWNER_REQUEST_ID);
});

test("drafts-always-styled: a read over a read-only styles folder writes nothing there, and only appends its want", async () => {
  his[GROUP] = MIN_HIS_MESSAGES;
  mkdirSync(COMMUNICATION_STYLES, { recursive: true });
  chmodSync(COMMUNICATION_STYLES, 0o500);
  try {
    expect(styleForChat(chatRefOf("whatsapp", GROUP))).toEqual({
      digest: "none",
      lines: [],
    });
    await readChatStyles(
      [chatRefOf("whatsapp", GROUP), chatRefOf("whatsapp", ONE)],
      noneSent,
      NOW,
      nobody
    );
    expect(readdirSync(COMMUNICATION_STYLES)).toEqual([]);
    expect(readStyleWants().map((w) => w.ref)).toEqual([
      chatRefOf("whatsapp", GROUP),
    ]);
  } finally {
    chmodSync(COMMUNICATION_STYLES, 0o700);
  }
});

test("drafts-always-styled: a chat style is made from the chat's own sample with the chat prompt; fewer than 5 of his messages make no call", async () => {
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [
      {
        kind: "chat",
        quotes: ["ok 1"],
        text: "Short, lowercase.",
        writer: "owner",
      },
    ],
  });
  try {
    his[GROUP] = MIN_HIS_MESSAGES - 1;
    const want = {
      ref: chatRefOf("whatsapp", GROUP),
      sample: chatRefOf("whatsapp", GROUP),
    };
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("no writing");
    expect(ask).not.toHaveBeenCalled();
    his[GROUP] = MIN_HIS_MESSAGES;
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("made");
    expect(ask).toHaveBeenCalledTimes(1);
    const call = z
      .object({
        input: z.object({
          chat: z.string(),
          messages: z.array(z.object({ who: z.string() })),
        }),
        prompt: z.string(),
      })
      .parse(ask.mock.calls[0]?.[0]);
    expect(call.prompt).toBe("memory-chat-style.v1");
    expect(call.input.chat).toBe("Climbing group");
    expect(call.input.messages.filter((m) => m.who === "me")).toHaveLength(
      MIN_HIS_MESSAGES
    );
    expect(styleForChat(want.ref)).toMatchObject({
      lines: [{ text: "Short, lowercase." }],
    });
  } finally {
    ask.mockRestore();
  }
});

test("deletion-hides-derived: a style read from words he deletes meanwhile is not written, even a first one", async () => {
  const ref = chatRefOf("whatsapp", GROUP);
  rmSync(communicationStylePath(ref), { force: true });
  his[GROUP] = MIN_HIS_MESSAGES;
  const ask = spyOn(models, "askOnce").mockImplementation(() => {
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: new Date(clock().getTime() + 1).toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m1"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    return Promise.resolve(
      JSON.parse(
        JSON.stringify({
          lines: [
            { kind: "chat", quotes: [], text: "Short.", writer: "owner" },
          ],
        })
      )
    );
  });
  try {
    expect(await makeCommunicationStyle({ ref, sample: ref }, SENT, NOW)).toBe(
      "failed"
    );
    expect(styleForChat(ref, () => [])).toEqual({ digest: "none", lines: [] });
  } finally {
    ask.mockRestore();
    rmSync(CORRECTIONS, { force: true });
  }
});

test("styles-unchanged-inputs-no-call: a style made again from the same sample by the same prompt makes no call and leaves its file", async () => {
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [{ kind: "chat", quotes: [], text: "Short.", writer: "owner" }],
  });
  try {
    his[GROUP] = MIN_HIS_MESSAGES;
    const ref = chatRefOf("whatsapp", GROUP);
    const want = { ref, sample: ref };
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("made");
    const file = Bun.file(communicationStylePath(ref));
    const [text, at] = [await file.text(), file.lastModified];
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("made");
    expect(ask).toHaveBeenCalledTimes(1);
    expect([await file.text(), file.lastModified]).toEqual([text, at]);
  } finally {
    ask.mockRestore();
  }
});

test("mail-draft-carries-style: an unpaged mail recipient with writing gets a mail style of its own via readMailStyleNow", async () => {
  const sentTo: { at: string; id: string; subject: string }[] = [];
  const mail: Descriptor = {
    kind: "mail",
    label: "Mail",
    name: "mail",
    onMap: false,
    read: () =>
      sentTo.map((m) => ({
        at: m.at,
        chat: "thread",
        fromMe: true,
        id: m.id,
        sender: "me",
        source: "mail",
        text: `Dear Kit, ${m.subject}. Best, me`,
      })),
    readSentTo: () => sentTo,
    silentAfter: 0,
  };
  spyOn(sourcesModule, "enabledSources").mockReturnValue([mail]);
  expect(
    await readMailStyleNow("kit@example.com", noneSent, NOW, nobody)
  ).toEqual({
    address: "kit@example.com",
    communicationStyle: [],
    communicationStyleState: { digest: "none" },
  });
  for (let i = 0; i < MIN_HIS_MESSAGES; i += 1) {
    sentTo.push({
      at: new Date(NOW.getTime() - (i + 1) * DAY).toISOString(),
      id: `mail:${i}`,
      subject: `note ${i}`,
    });
  }
  expect(
    await readMailStyleNow("kit@example.com", noneSent, NOW, nobody)
  ).toEqual({
    address: "kit@example.com",
    communicationStyle: [],
    communicationStyleState: { state: "being made" },
  });
  const ref = mailStyleRefOf("kit@example.com");
  expect(readStyleWants()).toMatchObject([{ ref, sample: ref }]);
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [
      {
        kind: "mail",
        quotes: [],
        text: "Formal, signs off Best.",
        writer: "owner",
      },
    ],
  });
  try {
    expect(await makeCommunicationStyle({ ref, sample: ref }, SENT, NOW)).toBe(
      "made"
    );
    expect(ask.mock.calls[0]?.[0]?.prompt).toBe(
      "memory-communication-style.v3"
    );
  } finally {
    ask.mockRestore();
  }
  expect(communicationStylePath(ref)).toMatch(MAIL_STYLE_FILE);
  rmSync(STYLE_WANTS, { force: true });
  const style = styleForChat(ref);
  const digest = "digest" in style ? style.digest : "";
  expect(digest).toMatch(DIGEST);
  expect(
    await readMailStyleNow("kit@example.com", noneSent, NOW, nobody)
  ).toMatchObject({
    address: "kit@example.com",
    communicationStyleState: { digest },
  });
});

/** A sent card as read, with what its send went into. */
const sentCard = (
  over: Partial<SubmittedRequestForOwner>
): SubmittedRequestForOwner => ({
  asker: "test",
  at: NOW.toISOString(),
  context: "",
  deadline: NOW.toISOString(),
  id: `dec_${"0".repeat(11)}${Math.random().toString(16).slice(2, 3)}`,
  kind: "asked",
  links: [],
  onSilence: null,
  options: [{ id: "send", label: "Send" }],
  question: "Send?",
  schemaVersion: 3,
  send: {
    at: NOW.toISOString(),
    eventId: "$e",
    id: "dec_000000000000",
    kind: "sent",
    schemaVersion: 3,
  },
  state: "answered",
  title: "Draft",
  ...over,
});
const stored = (over: object) => ({
  channel: "whatsapp",
  chat: ONE,
  to: "Mai",
  ...over,
});
const key = (text: string) => `whatsapp|${ONE}|${text}`;

test("style-learns-his-words-only: his typed and hand-edited bubbles teach his style; an untouched agent draft's bubbles, a translated typed card and a hand edit's unchanged bubbles never do", () => {
  const edited = sentCard({
    changed: ["edit:hand"],
    draft: stored({ bubbles: ["Hi Mai", "running late, 10 min"] }),
    id: "dec_00000000000a",
  });
  const notHis = sentDraftsOf([
    sentCard({
      draft: stored({ bubbles: ["Agent hello", "Agent bubble two"] }),
    }),
    sentCard({ draft: stored({ text: "typed by me" }), origin: "typed" }),
    sentCard({
      draft: stored({ text: "ฉันมาสาย", translation: "I'm late" }),
      origin: "typed",
    }),
    sentCard({
      draft: stored({ bubbles: ["Hi Mai", "On my way"] }),
      send: undefined,
      state: "withdrawn",
      withdrawn: {
        at: NOW.toISOString(),
        id: "dec_00000000000b",
        kind: "withdrawn",
        replacedBy: "dec_00000000000a",
        schemaVersion: 3,
        why: "edited",
      },
    }),
    edited,
  ]);
  expect(notHis.has(key("Agent hello"))).toBe(true);
  expect(notHis.has(key("Agent bubble two"))).toBe(true);
  expect(notHis.has(key("typed by me"))).toBe(false);
  expect(notHis.has(key("ฉันมาสาย"))).toBe(true);
  expect(notHis.has(key("Hi Mai"))).toBe(true);
  expect(notHis.has(key("running late, 10 min"))).toBe(false);
});

test("style-learns-in-place-edits: after his edits to different bubbles and one bubble put back to Life's words, only the bubbles in his words teach his style", () => {
  const notHis = sentDraftsOf([
    sentCard({
      // Life wrote three bubbles; he rewrote 0, then 2, and put 1 back as Life had it: his are 0 and 2.
      bubblesByOwner: [0, 2],
      changed: ["edit:hand"],
      draft: stored({ bubbles: ["Hey Mai!", "Agent middle", "be there at 8"] }),
    }),
  ]);
  expect(notHis.has(key("Agent middle"))).toBe(true);
  expect(notHis.has(key("Hey Mai!"))).toBe(false);
  expect(notHis.has(key("be there at 8"))).toBe(false);
});

test("a style read for a draft where no writing exists appends no want: `none` stays the truthful style", async () => {
  const path = `${STYLE_WANTS}.test`;
  try {
    expect(
      await styleOrWant("chat:whatsapp|x", "chat:whatsapp|x", NOW, noneSent, {
        hasWriting: () => false,
        path,
      })
    ).toEqual({ digest: "none", lines: [] });
    expect(readStyleWants(path)).toEqual([]);
    expect(
      await styleOrWant("chat:whatsapp|x", "chat:whatsapp|x", NOW, noneSent, {
        hasWriting: () => true,
        path,
      })
    ).toEqual({ state: "being made" });
    expect(
      await styleOrWant("chat:whatsapp|x", "chat:whatsapp|x", NOW, noneSent, {
        hasWriting: () => true,
        path,
      })
    ).toEqual({ state: "being made" });
    expect(readStyleWants(path)).toHaveLength(1);
  } finally {
    rmSync(path, { force: true });
  }
});

test("drafts-never-teach: a chat whose messages of his are all drafts Life sent reads 'none', wants nothing and makes no call", async () => {
  his[GROUP] = MIN_HIS_MESSAGES;
  const sent = new Set(
    Array.from(
      { length: MIN_HIS_MESSAGES },
      (_, i) => `whatsapp|${GROUP}|ok ${200 + i}`
    )
  );
  const [head] = await readChatStyles(
    [chatRefOf("whatsapp", GROUP)],
    () => sent,
    NOW,
    nobody
  );
  expect(head).toContain("(styleDigest: none)");
  expect(readStyleWants()).toEqual([]);
  const drafts = spyOn(agentQuestions, "sentDraftsNow").mockReturnValue(sent);
  const ask = spyOn(models, "askOnce");
  try {
    const want = {
      ref: chatRefOf("whatsapp", GROUP),
      sample: chatRefOf("whatsapp", GROUP),
    };
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("no writing");
    expect(ask).not.toHaveBeenCalled();
  } finally {
    drafts.mockRestore();
    ask.mockRestore();
  }
});

test("a paged person's style made from a want or an event reads their own sample, their 1:1 chats and mail as the night does, never the one chat", async () => {
  his[ONE] = MIN_HIS_MESSAGES;
  const event = (
    source: string,
    chat: string,
    i: number,
    fromMe: boolean
  ): SourceEvent => ({
    at: new Date(NOW.getTime() - (i + 1) * DAY).toISOString(),
    chat,
    fromMe,
    id: `${source}:${chat}/${i}`,
    sender: fromMe ? "Test Owner" : "Test Ana",
    source,
    text: `${source} ${fromMe ? "mine" : "theirs"} ${i}`,
  });
  const events = [0, 1, 2, 3, 4, 5].flatMap((i) => [
    event("imessage", "+15550000001", i, i % 2 === 0),
    event("mail", "thread-ana", i, i % 2 === 1),
  ]);
  const periodDeps = (unread: string[]): PeriodDeps => ({
    path: join(mkdtempSync(join(tmpdir(), "styles-")), "p.sqlite"),
    read: (name, since, before) => {
      if (unread.includes(name)) {
        throw new Error("made-up failure");
      }
      return events.filter(
        (e) =>
          e.source === name &&
          Date.parse(e.at) >= since.getTime() &&
          (!before || Date.parse(e.at) < before.getTime())
      );
    },
    sources: () => [{ name: "imessage" }, { name: "mail" }],
  });
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [
      { kind: "chat", quotes: [], text: "Warm, short.", writer: "owner" },
    ],
  });
  try {
    const ana = "person:test-ana";
    expect(
      await makeCommunicationStyle(
        { ref: ana, sample: chatRefOf("whatsapp", ONE) },
        SENT,
        NOW,
        periodDeps([])
      )
    ).toBe("made");
    const call = ask.mock.calls[0]?.[0];
    const { input } = z
      .object({
        input: z.object({
          chat: z.array(z.object({ text: z.string() })),
          mail: z.array(z.object({ text: z.string() })),
        }),
      })
      .parse(call);
    expect(input.chat.map((m) => m.text)).toContain("imessage mine 0");
    expect(input.mail.map((m) => m.text)).toContain("mail mine 1");
    expect(input.chat.some((m) => m.text.startsWith("ok "))).toBe(false);
    // A source it could not read: made from the chat that passed the gate, so a draft to them never waits on it.
    rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });
    expect(
      await makeCommunicationStyle(
        { ref: ana, sample: chatRefOf("whatsapp", ONE) },
        SENT,
        NOW,
        periodDeps(["mail"])
      )
    ).toBe("made");
    const fallback = z
      .object({
        input: z.object({
          chat: z.array(z.object({ text: z.string() })),
          mail: z.array(z.unknown()),
        }),
      })
      .parse(ask.mock.calls[1]?.[0]);
    expect(fallback.input.chat.some((m) => m.text.startsWith("ok "))).toBe(
      true
    );
    expect(fallback.input.mail).toEqual([]);
    const storedStyle = styleForChat(ana);
    expect("digest" in storedStyle ? storedStyle.digest : "").toMatch(DIGEST);
  } finally {
    ask.mockRestore();
  }
});
