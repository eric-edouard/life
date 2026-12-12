import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as models from "../../models/llm";
import type { SourceEvent } from "../../records/source";
import type { Descriptor, MessagingReads } from "../../sources/shared/contract";
import type { ChatMessage, ChatSummary } from "../../wire/chat-message";
import type { MessageDraft, StoredDraft } from "../asks/draft";
import { bubbleDigestsOf, cursorAt } from "../asks/draft";
import { typedRequestOf } from "../owner-requests/request-submission";
import { submitOwnerRequest } from "../owner-requests/submit-owner-request";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import { DECISIONS } from "../owner-requests/submitted-request-events";
// biome-ignore lint/performance/noNamespaceImport: a test stands in for the drafts Life sent
import * as agentQuestions from "../owner-requests/submitted-requests";
import { chatRefOf } from "../refs/refs";
import { COMMUNICATION_STYLES } from "../store/memory-paths";
// biome-ignore lint/performance/noNamespaceImport: a test stands in for the sources Life reads
import * as sourcesModule from "../units/sources";
import {
  communicationStylePath,
  styleForChat,
} from "./communication-style-read";
import { makeCommunicationStyle } from "./communication-styles";
import {
  draftStyleRefusalOf,
  readChatStyles,
  styleOrWant,
} from "./record-style-wants";
import type { StylePeople } from "./style-samples";
import { MIN_HIS_MESSAGES, sentDraftsOf } from "./style-samples";
import { mailStyleRefOf, styleTargetOfChat } from "./style-targets";
import { readStyleWants, STYLE_WANTS } from "./style-wants";

/** The drafts Life sent, read through the cards' module so a test may stub `sentDraftsNow`. */
const SENT = { sentDrafts: (now?: Date) => agentQuestions.sentDraftsNow(now) };

// Communication styles in every draft (chats-tab spec §7.3, D39), on made-up chats and people: which style a draft
// takes, the want a read leaves, the refusal of an agent's draft without the style's digest, and what teaches a style.

const NOW = new Date("2026-12-09T09:00:00.000Z");
const DECISION_ID = /^dec_/;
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
    fromMe,
    id: `whatsapp:${chat}/${i}`,
    sender: fromMe ? "me" : "+66800000001",
    text: fromMe ? `ok ${i}` : `hello ${i}`,
  } as ChatMessage;
}
const messaging: MessagingReads = {
  chatList: (_since, _before, o) =>
    (o?.chats ?? []).map(
      (chat) =>
        ({
          chat,
          isGroup: chat === GROUP,
          members:
            chat === GROUP
              ? ["+66800000001", "+66800000002"]
              : ["+66800000001"],
          name: chat === GROUP ? "Climbing group" : null,
        }) as ChatSummary
    ),
  page: (chat, _at, limit) =>
    Array.from({ length: 200 + (his[chat] ?? 0) }, (_, i) =>
      chatMessage(chat, i, i >= 200)
    )
      .toReversed()
      .slice(0, limit),
  readChatKeyOf: () => (chat) => chat,
} as MessagingReads;
const whatsapp = {
  kind: "chat",
  label: "WhatsApp",
  messaging,
  name: "whatsapp",
  read: () => [],
  send: {
    block: async () => undefined,
    holds: (chats: string[]) => chats,
    takes: () => ({}),
  },
} as unknown as Descriptor;

const noneSent = () => new Set<string>();
const nobody = (): Promise<StylePeople> =>
  Promise.resolve({ paged: new Set(), resolve: () => undefined });
const maiPaged = (): Promise<StylePeople> =>
  Promise.resolve({ paged: new Set([MAI]), resolve: () => MAI });

beforeEach(() => {
  his = {};
  spyOn(sourcesModule, "enabledSources").mockReturnValue([whatsapp] as never);
});
afterEach(() => {
  rmSync(STYLE_WANTS, { force: true });
  rmSync(DECISIONS, { force: true });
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
const intoChat = (chat: string) => (asked: MessageDraft) =>
  Promise.resolve({ ...asked, chat } as StoredDraft);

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

  // No writing of his (200 of theirs, none of his): "none" is the truthful style, nothing wanted.
  const ask = (over: Partial<MessageDraft> = {}) =>
    submitOwnerRequest("planner", cardWith(over), NOW, intoChat(GROUP));
  await expect(ask()).rejects.toThrow(
    "Not asked: the chat's communication style changed or was not read: read it with `read_chat_history` (`chat`)"
  );
  const asked = await ask({ styleDigest: "none" });
  await submitOwnerRequest("planner", { why: "test", withdraw: asked.id }, NOW);
  expect(readStyleWants()).toEqual([]);

  // Writing exists and no style: the ask is refused "being made" and one want is appended, however many ask.
  his[GROUP] = MIN_HIS_MESSAGES;
  for (const _ of [1, 2]) {
    // biome-ignore lint/performance/noAwaitInLoops: two asks one after the other
    await expect(ask({ styleDigest: "none" })).rejects.toThrow(
      "Not asked: this chat's communication style is being made: read it with `read_chat_history` again in a minute."
    );
  }
  expect(readStyleWants().map((w) => w.ref)).toEqual([
    chatRefOf("whatsapp", GROUP),
  ]);
  expect(
    await readChatStyles([chatRefOf("whatsapp", GROUP)], noneSent, NOW, nobody)
  ).toEqual([
    `The communication style of ${chatRefOf("whatsapp", GROUP)} (its communication style is being made: read again in a minute before drafting):`,
  ]);

  // Made (by the maker, under the lock): the read gives its digest, and the draft naming it is asked.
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
  expect(head).toContain(
    `(styleDigest: ${style.digest}: a draft here carries it)`
  );
  const refused = ask({ styleDigest: "none" });
  await expect(refused).rejects.toThrow(
    "read it with `read_chat_history` (`chat`)"
  );
  await refused.catch((e: Error) =>
    expect(e.message).not.toContain(style.digest)
  );
  expect((await ask({ styleDigest: style.digest })).id).toMatch(DECISION_ID);

  // The main session asking as the owner carries it too; only his typed card is exempt (`typed`).
  await expect(
    submitOwnerRequest(OWNER_ASKER, cardWith({}), NOW, intoChat(GROUP))
  ).rejects.toThrow("styleDigest");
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
  expect(typed.id).toMatch(DECISION_ID);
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
    await draftStyleRefusalOf(
      { channel: "whatsapp", chat: GROUP, text: "hi", to: "Climbing group" },
      undefined,
      NOW,
      noneSent,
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
  } as never);
  try {
    his[GROUP] = MIN_HIS_MESSAGES - 1;
    const want = {
      ref: chatRefOf("whatsapp", GROUP),
      sample: chatRefOf("whatsapp", GROUP),
    };
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("no writing");
    expect(ask).toHaveBeenCalledTimes(0);
    his[GROUP] = MIN_HIS_MESSAGES;
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("made");
    expect(ask).toHaveBeenCalledTimes(1);
    const call = ask.mock.calls[0]?.[0] as {
      input: { chat: string; messages: { who: string }[] };
      prompt: string;
    };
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

test("styles-unchanged-inputs-no-call: a style made again from the same sample by the same prompt makes no call and leaves its file", async () => {
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [{ kind: "chat", quotes: [], text: "Short.", writer: "owner" }],
  } as never);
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

test("mail-draft-carries-style: an agent's mail draft names its first recipient's style; 'none' where no writing exists; an unpaged recipient with writing gets a mail style of its own", async () => {
  const sentTo: { at: string; id: string; subject: string }[] = [];
  const mail = {
    kind: "mail",
    label: "Mail",
    name: "mail",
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
  } as unknown as Descriptor;
  spyOn(sourcesModule, "enabledSources").mockReturnValue([mail] as never);
  const draft = {
    channel: "mail",
    from: "me@example.com",
    subject: "Invoice",
    text: "Dear Kit, attached.",
    to: "Kit <kit@example.com>",
  };
  expect(
    await draftStyleRefusalOf(draft, undefined, NOW, noneSent, nobody)
  ).toContain("read it with `read_people_and_organizations` (`name`)");
  expect(
    await draftStyleRefusalOf(draft, "none", NOW, noneSent, nobody)
  ).toBeUndefined();
  for (let i = 0; i < MIN_HIS_MESSAGES; i += 1) {
    sentTo.push({
      at: new Date(NOW.getTime() - (i + 1) * DAY).toISOString(),
      id: `mail:${i}`,
      subject: `note ${i}`,
    });
  }
  expect(
    await draftStyleRefusalOf(draft, "none", NOW, noneSent, nobody)
  ).toContain("being made");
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
  } as never);
  try {
    expect(await makeCommunicationStyle({ ref, sample: ref }, SENT, NOW)).toBe(
      "made"
    );
    expect(
      (ask.mock.calls[0]?.[0] as unknown as { prompt: string } | undefined)
        ?.prompt
    ).toBe("memory-communication-style.v3");
  } finally {
    ask.mockRestore();
  }
  expect(communicationStylePath(ref)).toMatch(MAIL_STYLE_FILE);
  rmSync(STYLE_WANTS, { force: true });
  const style = styleForChat(ref);
  const digest = "digest" in style ? style.digest : "";
  expect(digest).toMatch(DIGEST);
  expect(
    await draftStyleRefusalOf(draft, digest, NOW, noneSent, nobody)
  ).toBeUndefined();
  // A paged recipient's mail takes the person's style.
  await writeStyle(MAI);
  const mais = styleForChat(MAI);
  expect(
    await draftStyleRefusalOf(
      draft,
      "digest" in mais ? mais.digest : "",
      NOW,
      noneSent,
      maiPaged
    )
  ).toBeUndefined();
});

/** A sent card as read, with what its send went into. */
const sentCard = (
  over: Partial<SubmittedRequestForOwner>
): SubmittedRequestForOwner =>
  ({
    id: `dec_${"0".repeat(11)}${Math.random().toString(16).slice(2, 3)}`,
    send: { eventId: "$e" },
    state: "answered",
    ...over,
  }) as unknown as SubmittedRequestForOwner;
const stored = (over: object) => ({
  channel: "whatsapp",
  chat: ONE,
  to: "Mai",
  ...over,
});
const key = (text: string) => `whatsapp|${ONE}|${text}`;

test("style-learns-his-words-only: his typed and hand-edited bubbles teach his style; an untouched agent draft's bubbles, a translated typed card, a picked suggestion's unchanged bubbles and a hand edit's unchanged bubbles never do", () => {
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
      draft: stored({ text: "Sounds good!" }),
      fromSuggestion: {
        digest: bubbleDigestsOf(["Sounds good!"]),
        id: "sug_000000000001",
      },
      origin: "typed",
    }),
    sentCard({
      draft: stored({ bubbles: ["Sure thing", "See you at 8 instead"] }),
      fromSuggestion: {
        digest: bubbleDigestsOf(["Sure thing", "See you at 7"]),
        id: "sug_000000000002",
      },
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
  expect(notHis.has(key("Sounds good!"))).toBe(true);
  expect(notHis.has(key("Sure thing"))).toBe(true);
  expect(notHis.has(key("See you at 8 instead"))).toBe(false);
  expect(notHis.has(key("Hi Mai"))).toBe(true);
  expect(notHis.has(key("running late, 10 min"))).toBe(false);
});

test("style-skips-quick-suggestion-words: a typed card's bubbles sent as its quick suggestion had them are Life's words; the ones he changed are his", () => {
  const notHis = sentDraftsOf([
    sentCard({
      draft: stored({ bubbles: ["See you at 8", "my own words"] }),
      fromSuggestion: {
        digest: bubbleDigestsOf(["See you at 8", "Bring the keys"]),
        id: "sug_1",
      },
      origin: "typed",
    }),
  ]);
  expect(notHis.has(key("See you at 8"))).toBe(true);
  expect(notHis.has(key("my own words"))).toBe(false);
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
  expect(head).toContain("(styleDigest: none: a draft here carries it)");
  expect(readStyleWants()).toEqual([]);
  const drafts = spyOn(agentQuestions, "sentDraftsNow").mockReturnValue(sent);
  const ask = spyOn(models, "askOnce");
  try {
    const want = {
      ref: chatRefOf("whatsapp", GROUP),
      sample: chatRefOf("whatsapp", GROUP),
    };
    expect(await makeCommunicationStyle(want, SENT, NOW)).toBe("no writing");
    expect(ask).toHaveBeenCalledTimes(0);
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
  ): SourceEvent =>
    ({
      at: new Date(NOW.getTime() - (i + 1) * DAY).toISOString(),
      chat,
      fromMe,
      id: `${source}:${chat}/${i}`,
      sender: fromMe ? "Test Owner" : "Test Ana",
      source,
      text: `${source} ${fromMe ? "mine" : "theirs"} ${i}`,
    }) as SourceEvent;
  const events = [0, 1, 2, 3, 4, 5].flatMap((i) => [
    event("imessage", "+15550000001", i, i % 2 === 0),
    event("mail", "thread-ana", i, i % 2 === 1),
  ]);
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    lines: [
      { kind: "chat", quotes: [], text: "Warm, short.", writer: "owner" },
    ],
  } as never);
  try {
    const ana = "person:test-ana";
    expect(
      await makeCommunicationStyle(
        { ref: ana, sample: chatRefOf("whatsapp", ONE) },
        SENT,
        NOW,
        () => Promise.resolve({ events, failed: [], since: new Date(0) })
      )
    ).toBe("made");
    const call = ask.mock.calls[0]?.[0];
    const { input } = call as unknown as {
      input: { chat: { text: string }[]; mail: { text: string }[] };
    };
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
        () => Promise.resolve({ events, failed: ["mail"], since: new Date(0) })
      )
    ).toBe("made");
    const fallback = ask.mock.calls[1]?.[0] as unknown as {
      input: { chat: { text: string }[]; mail: unknown[] };
    };
    expect(fallback.input.chat.some((m) => m.text.startsWith("ok "))).toBe(
      true
    );
    expect(fallback.input.mail).toEqual([]);
    expect(styleForChat(ana)).toMatchObject({
      digest: expect.stringMatching(DIGEST),
    });
  } finally {
    ask.mockRestore();
  }
});
