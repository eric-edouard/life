import { expect, test } from "bun:test";
import {
  appendFileSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_DATA_DIR } from "../../core/paths";
import { InferredPerson } from "../../records/inferred-person";
import { ME } from "../../records/people-file";
import type { SourceEvent } from "../../records/source";
import { contentOf } from "../../sources/matrix/matrix-content";
import type { Outgoing, SendPath } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import {
  ana,
  draftSourceLine,
  fileWith,
  hi,
  NOW,
  SINCE,
  source,
  useSendnetBridge as setupSendnetBridge,
} from "../../test-data/draft-sources";
import { fakeMessaging, TAKES_ALL } from "../../test-data/messaging-fake";
import { StoredDraft } from "../asks/draft";
import { readPeople } from "../people/read-people";
import { INFERRED } from "../store/memory-paths";
import { resolveDraft } from "./draft-ask";
import {
  chatTakesLinesOf,
  withoutNeedlessTranslation,
} from "./draft-ask-parts";
import { sendDraft } from "./draft-send";
import { cloneToSend } from "./send-files";

setupSendnetBridge();

test("a draft names one chat its bridge holds: a chat key, or a person with one such 1:1 chat; its name and a group's people are what his card shows", async () => {
  const sendnet = source("sendnet", [
    draftSourceLine("!ana:life.local", "Test Ana"),
    draftSourceLine("ana-export-id", "Test Ana"),
    draftSourceLine("!crew:life.local", "Boat crew"),
    { ...draftSourceLine("!kit:life.local", "Test Kit"), chatName: undefined },
    {
      ...draftSourceLine("!crewless:life.local", "Test Kit"),
      chatName: undefined,
    },
  ]);
  const read = (to: string) =>
    resolveDraft({ channel: "sendnet", text: hi, to }, NOW, [sendnet]);
  expect((await read("!kit:life.local")).to).toBe("Test Kit"); // Regression case recipient-unnamed-chat: a 1:1 chat with no stored name reads as the one person writing there; a group's stays its key.
  expect((await read("!crewless:life.local")).to).toBe("!crewless:life.local");
  expect(await read("!crew:life.local")).toMatchObject({
    channel: "sendnet",
    chat: "!crew:life.local",
    people: 5,
    text: hi,
    to: "Boat crew",
  });
  // The chat's own ref, as Life names it on his screen; another network's names no chat here.
  expect(await read("chat:sendnet|!crew:life.local")).toMatchObject({
    chat: "!crew:life.local",
    to: "Boat crew",
  });
  await expect(read("chat:whatsapp|!crew:life.local")).rejects.toThrow(
    "no chat of sendnet"
  );
  // A ref is that chat or none: never the person its key happens to name.
  await expect(read("chat:sendnet|Test Ana")).rejects.toThrow("no chat");
  const toAna = await read("Test Ana");
  expect(toAna).toMatchObject({ chat: "!ana:life.local" });
  expect(toAna.people).toBeUndefined();
  // Regression case draft-unsendable-chat-copy-card: a chat he has that no send path holds is his to copy, never refused.
  for (const to of ["ana-export-id", "chat:sendnet|ana-export-id"]) {
    expect(await read(to)).toMatchObject({
      chat: "ana-export-id",
      sendBlocked: "sendnet doesn't hold this chat now",
      text: hi,
      to: "Test Ana",
    });
  }
  await expect(read("Nobody Known")).rejects.toThrow("no chat");
});

// Regression case draft-chat-room-made-again.
test("a chat under the key it had before is drafted into by the key it goes by now, with what was written under both", async () => {
  const sendnet: Descriptor = {
    ...source("sendnet", [
      draftSourceLine("ana-old-room", "Test Ana"),
      draftSourceLine("!ana:life.local", "Test Ana"),
    ]),
    messaging: {
      ...fakeMessaging([]).reads,
      readChatKeyOf: () => (key) =>
        key === "ana-old-room" ? "!ana:life.local" : key,
    },
  };
  for (const to of [
    "chat:sendnet|ana-old-room",
    "ana-old-room",
    "!ana:life.local",
    "Test Ana",
  ]) {
    const draft = await resolveDraft(
      { channel: "sendnet", text: hi, to },
      NOW,
      [sendnet]
    );
    expect(draft).toMatchObject({ chat: "!ana:life.local", to: "Test Ana" });
    expect(draft.sendBlocked).toBeUndefined();
    expect(draft.recent).toHaveLength(2);
  }
});

test("a draft is refused when asked: two chats for one person, or a source that doesn't send", async () => {
  const two = source("sendnet", [
    draftSourceLine("!ana:life.local", "Test Ana"),
    draftSourceLine("!ana2:life.local", "Test Ana"),
  ]);
  const ask = (channel: string, sources: Descriptor[]) =>
    resolveDraft({ channel, text: hi, to: "Test Ana" }, NOW, sources);
  await expect(ask("sendnet", [two])).rejects.toThrow(
    "Test Ana has 2 chats on sendnet"
  );
  const mail: Descriptor = {
    ...two,
    kind: "mail",
    name: "mail",
    send: undefined,
  };
  await expect(ask("mail", [mail, two])).rejects.toThrow("one of sendnet");
  await expect(
    resolveDraft({ channel: "sendnet", to: "Test Ana" }, NOW, [two])
  ).rejects.toThrow("needs `text`");
});

test("bridged-group-left-with-one: a draft into a group by its bridge's record says it is one, however few are left, and takes no member's name", async () => {
  const sendnet: Descriptor = {
    ...source("sendnet", [
      draftSourceLine("!pair:life.local", "Ana, Ben"),
      {
        ...draftSourceLine("!kit:life.local", "Test Kit"),
        chatName: undefined,
      },
    ]),
    isPortalGroup: () => true,
  };
  const read = (to: string) =>
    resolveDraft({ channel: "sendnet", text: hi, to }, NOW, [sendnet]);
  expect(await read("!pair:life.local")).toMatchObject({
    people: 2,
    to: "Ana, Ben",
  });
  expect((await read("!kit:life.local")).to).toBe("!kit:life.local");
  // As it is stored, and a network that tells a group by its id.
  const byId = { ...sendnet, group: () => true, isPortalGroup: undefined };
  for (const s of [sendnet, byId]) {
    const draft = await resolveDraft(
      { channel: "sendnet", text: hi, to: "!pair:life.local" },
      NOW,
      [s]
    );
    expect(StoredDraft.parse(draft).people).toBe(2);
  }
});

// Regression case draft-1-bridge-off-copy-card.
test("with its bridge off, a text draft is still stored, its chat read from the archive alone, his to copy; anything but text is refused", async () => {
  const elsewhere = source("elsewhere", [
    draftSourceLine("ana-export-id", "Test Ana"),
    draftSourceLine("!ana:life.local", "Test Ana"),
  ]);
  const ask = (over: object) =>
    resolveDraft(
      { channel: "elsewhere", text: hi, to: "Test Ana", ...over },
      NOW,
      [elsewhere]
    );
  expect(await ask({})).toMatchObject({
    chat: "!ana:life.local",
    sendBlocked: "elsewhere's bridge isn't on this Mac",
    text: hi,
    to: "Test Ana",
  });
  await expect(ask({ to: "Nobody Known" })).rejects.toThrow("no chat");
  await expect(ask({ onMessage: "!ana:life.local:1" })).rejects.toThrow(
    "his to copy and send himself: text only"
  );
});

test("a chat that doesn't exist yet opens by its id when the source can open it; a group it never saw, or a name, doesn't", async () => {
  const wa = source(
    "whatsapp",
    [draftSourceLine("!ana:life.local", "Test Ana")],
    true
  );
  const read = (to: string) =>
    resolveDraft({ channel: "whatsapp", text: hi, to }, NOW, [wa]);
  expect(await read("66123456@s.whatsapp.net")).toEqual({
    channel: "whatsapp",
    chat: "66123456@s.whatsapp.net",
    recent: [],
    text: hi,
    to: "Test Kit",
  });
  await expect(read("120@g.us")).rejects.toThrow(
    "a group it never saw can't be opened"
  );
  await expect(read("Nobody Known")).rejects.toThrow("no chat");
  // A chat Life has no messages of can't be replied in or mention anyone.
  await expect(
    resolveDraft(
      {
        channel: "whatsapp",
        onMessage: "x",
        text: hi,
        to: "66123456@s.whatsapp.net",
      },
      NOW,
      [wa]
    )
  ).rejects.toThrow("isn't a message of");
});

test("the message replied or reacted to is stamped as its sender and first 300 characters; one the chat doesn't hold is refused", async () => {
  const net = source("sendnet", [
    ana(),
    ana({ fromMe: true, id: "m2", sender: "me" }),
  ]);
  const base = { channel: "sendnet", to: "Test Ana" };
  const reply = await resolveDraft(
    { ...base, onMessage: ana().id, text: hi },
    NOW,
    [net]
  );
  expect(reply.quoted).toEqual({ sender: "ana-handle", text: "x".repeat(300) });
  // A known person's handle is stamped as the name his card shows, never the raw phone (#2511).
  const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = readFileSync(file, "utf-8");
  writeFileSync(
    file,
    `${was}  - id: test-kit\n    name: Kit Moreau\n    handles: { phone: ["+15550000077"] }\n`
  );
  try {
    const known = await resolveDraft(
      { channel: "sendnet", onMessage: "m3", text: hi, to: "!ana:life.local" },
      NOW,
      [source("sendnet", [ana({ id: "m3", sender: "+15550000077" })])]
    );
    expect(known.quoted?.sender).toBe("Kit Moreau");
  } finally {
    writeFileSync(file, was);
  }
  const react = (onMessage: string, events = net) =>
    resolveDraft({ ...base, onMessage, reaction: "👍" }, NOW, [events]);
  expect((await react("m2")).quoted?.sender).toBe("me");
  // reaction-target-file-and-gone: a reaction's message is all he sees of it, stamped whole, its file too (#807).
  expect((await react(ana().id)).quoted?.text).toHaveLength(400);
  const files = [{ mime: "image/jpeg", name: "boat.jpg", ref: "x:9" }];
  const old = ana({ at: "2026-01-02T08:00:00Z", files, text: "\uFFFC" });
  expect((await react(ana().id, source("sendnet", [old]))).quoted).toEqual({
    file: { kind: "photo", name: "Photo" },
    sender: "ana-handle",
    text: "",
  });
  // One deleted for everyone, or dated after the card, is refused (#807).
  const gone = (over: Partial<SourceEvent>) =>
    react(ana().id, source("sendnet", [ana(over)]));
  await expect(gone({ deleted: true })).rejects.toThrow("deleted for");
  await expect(gone({ at: "2026-11-19T08:00:00Z" })).rejects.toThrow("after");
  await expect(react("sendnet:!other/$e9")).rejects.toThrow(
    "isn't a message of Test Ana"
  );
});

test("his card shows the chat's last 3 messages within 90 days before it was asked, oldest first: sender, words, first file; no calls", async () => {
  const at = (day: string, over: Partial<SourceEvent>): SourceEvent => ({
    ...ana(),
    at: `${day}T12:00:00.000Z`,
    id: day,
    ...over,
  });
  const net = source("sendnet", [
    at("2026-08-01", { text: "too old" }),
    at("2026-11-11", { text: "one" }),
    at("2026-11-12", { fromMe: true, sender: "me", text: "two" }),
    at("2026-11-13", {
      files: [{ mime: "application/pdf", name: "menu.pdf", ref: "x:1" }],
      text: "\uFFFC",
    }),
    at("2026-11-14", { text: "four" }),
    at("2026-11-15", { phoneCall: { video: false }, text: "" }),
    // reaction-units-all-sources: the recent-message preview never treats a reaction as prose.
    at("2026-11-15", {
      isReaction: true,
      reaction: { key: "👍", onId: "earlier", onText: "Lunch" },
      text: "Liked Lunch",
    }),
    // Deleted for everyone, or after the card was asked: not what he saw.
    at("2026-11-16", { deleted: true, text: "gone" }),
    at("2026-11-19", { text: "later" }),
  ]);
  const { recent } = await resolveDraft(
    { channel: "sendnet", text: hi, to: "!ana:life.local" },
    NOW,
    [net]
  );
  expect(recent?.map(({ sender, ...m }) => m)).toEqual([
    { at: "2026-11-12T12:00:00.000Z", id: "2026-11-12", text: "two" },
    {
      at: "2026-11-13T12:00:00.000Z",
      file: { kind: "pdf", name: "menu.pdf" },
      id: "2026-11-13",
    },
    { at: "2026-11-14T12:00:00.000Z", id: "2026-11-14", text: "four" },
  ]);
  const people = await readPeople();
  expect(recent?.[0]?.sender).toEqual(people.partyOf(`person:${ME}`));
  expect(recent?.[2]?.sender).toEqual(people.partyOf("unknown:ana-handle"));
  // A file's name is redacted like its words.
  const secret = await resolveDraft(
    { channel: "sendnet", text: hi, to: "!ana:life.local" },
    NOW,
    [
      source("sendnet", [
        at("2026-11-14", {
          files: [
            { mime: "application/pdf", name: "OTP 123456.pdf", ref: "x" },
          ],
          text: "",
        }),
      ]),
    ]
  );
  expect(JSON.stringify(secret.recent)).not.toContain("123456");
  // What a draft into a chat takes is read from the send paths that hold it, with no message of it read.
  expect(chatTakesLinesOf("!quiet:life.local", [net])).toEqual([
    "(sendnet: a draft into this chat takes text, files, a reply (`onMessage`), a reaction (an emoji on `onMessage`), mentions; nothing else)",
  ]);
  expect(chatTakesLinesOf("not-held", [net])).toEqual([]);
  // A card asked before Life read the chat's last messages has none, and reads as it was.
  const { recent: _, ...old } = await resolveDraft(
    { channel: "sendnet", text: hi, to: "!ana:life.local" },
    NOW,
    [net]
  );
  expect(StoredDraft.parse(old)).toEqual(old);
});

// Regression case (23 Dec 2026 review): `@Kit` over Nora's `sender` notified Nora while his card showed Kit.
test("a mention is the name of the one it notifies: someone Life knows who wrote in the chat, by a name no other writer there has", async () => {
  const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = readFileSync(file, "utf-8");
  const [kit, nora, otherKit, guessed, marie, flower] = [
    "+15550000077",
    "+15550000078",
    "+15550000079",
    "+15550000080",
    "+15550000081",
    "+15550000082",
  ] as const;
  const person = (id: string, name: string, phone: string, more = "") =>
    `  - id: ${id}\n    name: ${name}\n    handles: { phone: ["${phone}"] }\n${more}`;
  writeFileSync(
    file,
    was +
      person("test-kit", "Kit Moreau", kit, "    aliases: [Skipper]\n") +
      person("test-nora", "Nora Lind", nora) +
      person(
        "test-kit-two",
        "Kit Varga",
        otherKit,
        "    aliases: [Skipper]\n"
      ) +
      person("test-marie", "Marie maman de Paul", marie) +
      person("test-flower", '"🌸"', flower)
  );
  appendJsonl(INFERRED, InferredPerson, [
    {
      area: null,
      at: "2026-11-10T12:00:00.000Z",
      confidence: 0.95,
      evidence: [{ quote: "it's me", unit: "unit_test" }],
      id: "inf_idris",
      madeBy: { engine: "claude", model: "test", prompt: "test", run: "test" },
      name: "Idris Keller",
      namesAndHandles: [guessed],
      person: null,
      project: null,
      relation: "friend",
      schemaVersion: 1,
    },
  ]);
  const crew = (...senders: string[]) =>
    source("sendnet", [
      ...senders.map((sender) =>
        ana({ chat: "!crew:life.local", id: `m-${sender}`, sender })
      ),
      ana({ chat: "!crew:life.local", fromMe: true, id: "m-me", sender: "me" }),
    ]);
  const all = crew(kit, nora, guessed, "stranger-handle");
  const ask = (name: string, sender: string, net = all) =>
    resolveDraft(
      {
        channel: "sendnet",
        mentions: [{ name, sender }],
        text: `Hi @${name}`,
        to: "!crew:life.local",
      },
      NOW,
      [net]
    );
  try {
    for (const name of ["Kit", "kit moreau", "Skipper"]) {
      expect((await ask(name, kit)).mentions).toEqual([{ name, sender: kit }]);
    }
    const refuses = (why: string, name: string, sender: string, net = all) =>
      expect(ask(name, sender, net)).rejects.toThrow(why);
    await refuses("isn't how Nora Lind's name starts", "Kit", nora);
    await refuses("isn't how Kit Moreau's name starts", "Ki", kit);
    // A contact's name may hold someone else's: only how it starts is theirs.
    const family = crew(marie, flower);
    await refuses("isn't how Marie maman de Paul's", "Paul", marie, family);
    expect((await ask("Marie", marie, family)).mentions).toHaveLength(1);
    expect((await ask("🌸", flower, family)).mentions).toHaveLength(1);
    await refuses("for sure who", "Idris", guessed);
    await refuses("for sure who", "Sam", "stranger-handle");
    await refuses("never wrote in", "Kit", "someone-else");
    await refuses("never wrote in", "Kit", "me");
    const twoKits = crew(kit, otherKit);
    await refuses("goes by Kit too", "Kit", kit, twoKits);
    await refuses("goes by Skipper too", "Skipper", kit, twoKits);
    expect((await ask("Kit Moreau", kit, twoKits)).mentions).toHaveLength(1);
  } finally {
    writeFileSync(file, was);
    rmSync(INFERRED, { force: true });
  }
});

// Regression case (5 Dec 2026 review): a link named link.txt was stamped "link.txt" while its target's bytes went:
// the card named one file and sent another. The name is the real file's now.
test("a file is stamped by its real path, its real name, size, type and digest; one that isn't a file, or that the chat refuses, is refused", async () => {
  const seen: Parameters<SendPath["refusal"]>[0][] = [];
  const net = source("sendnet", [ana()], false, (d) => {
    seen.push(d);
    return Promise.resolve(
      d.files?.some((f) => f.mime === "image/png") === true
        ? "this chat takes no image/png files"
        : undefined
    );
  });
  const { dir, path } = fileWith("lunch menu");
  const link = join(dir, "link.txt");
  symlinkSync(path, link);
  const ask = (...files: string[]) =>
    resolveDraft({ channel: "sendnet", files, to: "Test Ana" }, NOW, [net]);
  const stored = await ask(link);
  expect(stored.files).toEqual([
    {
      mime: "text/plain",
      name: "menu.txt",
      path: realpathSync(path),
      sha256: digest("sha256", Buffer.from("lunch menu"), 64),
      size: 10,
    },
  ]);
  // The chat judges it by its size: it gets a file to read only for the send.
  expect(seen[0]?.files?.[0]).toMatchObject({
    path: "",
    size: 10,
  });
  // Any number of them.
  expect(
    (await ask(...Array.from({ length: 12 }, () => path))).files
  ).toHaveLength(12);
  // A second file of a kind the chat refuses refuses the whole draft.
  await expect(ask(dir)).rejects.toThrow("isn't a file Life can send");
  await expect(ask(join(dir, "none.txt"))).rejects.toThrow("no file at");
  const png = fileWith("not really", "photo.png");
  await expect(ask(path, png.path)).rejects.toThrow(
    "can't send this: this chat takes no image/png files"
  );
  rmSync(dir, { force: true, recursive: true });
  rmSync(png.dir, { force: true, recursive: true });
});

test("a mail draft has no chat: its addresses as given, and a reply quotes the mail it answers with its subject", async () => {
  const sent: Outgoing[] = [];
  const mail: Descriptor = {
    ...source("mail", [
      {
        ...draftSourceLine("thread-1", "Friday?"),
        id: "mail:abc@mail.example.com",
        sender: "ana@example.com",
        text: `Friday?\n${"y".repeat(400)}`,
      },
      {
        ...draftSourceLine("thread-1", "Friday?"),
        at: "2026-11-11T12:00:00.000Z",
        id: "mail:other@mail.example.com",
        sender: "bo@example.com",
        text: `Friday?\nCode 424242 ${"z".repeat(300)} is your OTP`,
      },
      {
        ...draftSourceLine("thread-1", "Friday?"),
        fromMe: true,
        id: "mail:mine@mail.example.com",
        sender: "me@example.com",
        text: "Friday?\nHow about Friday?",
      },
      {
        ...draftSourceLine("thread-2", "OTP 123456"),
        id: "mail:code@mail.example.com",
        sender: "bo@example.com",
        text: "OTP 123456\nHere it is",
      },
    ]),
    kind: "mail",
    send: {
      block: () => Promise.resolve(undefined),
      holds: () => [],
      limitMs: () => 1000,
      refusal: (d) => {
        sent.push(d);
        return Promise.resolve(undefined);
      },
      send: () => Promise.resolve(["g1"]),
      takes: () => TAKES_ALL,
    },
  };
  const draft = {
    channel: "mail",
    from: "me@example.com",
    subject: "Re: Friday?",
    text: "Yes",
    to: "ana@example.com",
  };
  // A new mail shows no thread.
  expect(await resolveDraft(draft, NOW, [mail])).toEqual({
    ...draft,
    recent: [],
  });
  const reply = await resolveDraft(
    { ...draft, onMessage: "mail:abc@mail.example.com" },
    NOW,
    [mail]
  );
  expect(reply.chat).toBeUndefined();
  expect(reply.quoted).toMatchObject({
    sender: "ana@example.com",
    subject: "Friday?",
  });
  expect(reply.quoted?.text).toHaveLength(300);
  // His own sent mail is quoted as `me`, never his address (a mail's `sender` stays raw when `fromMe`).
  const mine = await resolveDraft(
    { ...draft, onMessage: "mail:mine@mail.example.com" },
    NOW,
    [mail]
  );
  expect(mine.quoted?.sender).toBe("me");
  // A reply shows its thread's last message: its sender and first line, the subject left out.
  expect(reply.recent).toHaveLength(1);
  expect(reply.recent?.[0]).toMatchObject({
    at: "2026-11-10T12:00:00.000Z",
    sender: { kind: "person" },
  });
  expect(reply.recent?.[0]?.text).toStartWith("yyyy");
  // A secret line is removed whole, before any cut.
  const other = await resolveDraft(
    { ...draft, onMessage: "mail:other@mail.example.com" },
    NOW,
    [mail]
  );
  expect(other.recent?.[0]?.text).not.toContain("424242");
  expect(other.quoted?.text).not.toContain("424242");
  // A quoted subject is redacted too; the subject he approves goes as written.
  const coded = await resolveDraft(
    { ...draft, onMessage: "mail:code@mail.example.com" },
    NOW,
    [mail]
  );
  expect(coded.quoted?.subject).not.toContain("123456");
  expect(coded.subject).toBe(draft.subject);
  expect(sent.at(-1)).toMatchObject({
    from: "me@example.com",
    to: "ana@example.com",
  });
  await expect(
    resolveDraft({ ...draft, onMessage: "mail:none@x" }, NOW, [mail])
  ).rejects.toThrow("give the id `search` cites for that mail, after `msg:");
  expect(
    await sendDraft(reply, "t", { isChatChecked: true, since: SINCE }, [mail])
  ).toEqual(["g1"]);
});

test("recent-file-uuid-name: a chat attachment with an opaque UUID path or source ref stamps a readable kind label, keeping real filenames", async () => {
  const net = source("sendnet", [
    ana({
      at: "2026-11-12T12:00:00.000Z",
      files: [
        {
          mime: "image/jpeg",
          path: "/tmp/archive/media/11111111-2222-4333-8444-555555555555.jpg",
          ref: "whatsapp:66600000001@s.whatsapp.net/SYNTHETIC0001",
        },
      ],
      id: "m-photo",
      text: "",
    }),
    ana({
      at: "2026-11-13T12:00:00.000Z",
      files: [
        {
          mime: "video/mp4",
          ref: "whatsapp:66600000001@s.whatsapp.net/SYNTHETIC0002",
        },
      ],
      id: "m-video",
      text: "",
    }),
    ana({
      at: "2026-11-14T12:00:00.000Z",
      files: [
        {
          mime: "application/pdf",
          name: "quote-2026.pdf",
          path: "/tmp/archive/media/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.pdf",
          ref: "whatsapp:66600000001@s.whatsapp.net/SYNTHETIC0003",
        },
      ],
      id: "m-doc",
      text: "",
    }),
  ]);
  const draft = await resolveDraft(
    {
      channel: "sendnet",
      onMessage: "m-photo",
      text: hi,
      to: "!ana:life.local",
    },
    NOW,
    [net]
  );
  expect(draft.quoted?.file).toEqual({ kind: "photo", name: "Photo" });
  expect(draft.recent?.map((m) => m.file)).toEqual([
    { kind: "photo", name: "Photo" },
    { kind: "video", name: "Video" },
    { kind: "pdf", name: "quote-2026.pdf" },
  ]);
});

test("chat-header-known-name: a 1:1 draft whose stored chatName is a bare phone number stamps the known person's name, keeping an unknown number formatted", async () => {
  const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = readFileSync(file, "utf-8");
  writeFileSync(
    file,
    `${was}  - id: test-nora\n    name: Nora Lind\n    handles: { phone: ["+66810000099"] }\n`
  );
  try {
    const net = source("sendnet", [
      {
        ...draftSourceLine("!nora:life.local", "+66 81 000 0099"),
        sender: "+66810000099",
      },
      {
        ...draftSourceLine("!stranger:life.local", "+66810000088"),
        sender: "+66810000088",
      },
    ]);
    const known = await resolveDraft(
      { channel: "sendnet", text: hi, to: "!nora:life.local" },
      NOW,
      [net]
    );
    expect(known.to).toBe("Nora Lind");
    const stranger = await resolveDraft(
      { channel: "sendnet", text: hi, to: "!stranger:life.local" },
      NOW,
      [net]
    );
    expect(stranger.to).toBe("+66 81 000 0088");
  } finally {
    writeFileSync(file, was);
  }
});

test("draft file stamping and verification enforce native isAbsolute before reading disk", async () => {
  const net = source("sendnet", [
    draftSourceLine("!ana:life.local", "Test Ana"),
  ]);
  const nonNative =
    process.platform === "win32" ? "relative.pdf" : "C:\\Users\\test\\a.pdf";
  await expect(
    resolveDraft(
      { channel: "sendnet", files: [nonNative], to: "!ana:life.local" },
      NOW,
      [net]
    )
  ).rejects.toThrow("no file at");
  await expect(
    cloneToSend(
      {
        mime: "application/pdf",
        name: "a.pdf",
        path: nonNative,
        sha256: "a".repeat(64),
        size: 1,
      },
      join(tmpdir(), "never-made")
    )
  ).rejects.toThrow("the file is gone");
});

test("a file still being written while its card is asked is refused, never stamped with a size that isn't its digest's", async () => {
  const net = source("sendnet", [ana()], false, () =>
    Promise.resolve(undefined)
  );
  const { dir, path } = fileWith("");
  truncateSync(path, 200_000_000);
  const timer = setInterval(() => appendFileSync(path, "more"), 1);
  try {
    await expect(
      resolveDraft({ channel: "sendnet", files: [path], to: "Test Ana" }, NOW, [
        net,
      ])
    ).rejects.toThrow("is still being written");
  } finally {
    clearInterval(timer);
    rmSync(dir, { force: true, recursive: true });
  }
});

test("draft-ask formatting: stamps room formatting, normalizes proposals (including blocked copy), preserves literal typed drafts", async () => {
  const waSource = source("whatsapp", [
    {
      ...draftSourceLine("!wa-ana:life.local", "Test Ana"),
      source: "whatsapp",
    },
  ]);
  if (!waSource.send) {
    throw new Error("expected waSource.send");
  }
  waSource.send = {
    ...waSource.send,
    takes: () => ({
      edit: false,
      file: true,
      formatting: ["bold", "italic", "unordered_list"],
      mentions: true,
      reaction: true,
      readReceipts: false,
      reply: true,
      typing: false,
      unsend: false,
    }),
  };

  // Agent proposal on WhatsApp: normalizes MD -> native WhatsApp syntax and stamps formatting
  const proposal = await resolveDraft(
    {
      channel: "whatsapp",
      text: "## Plan\n- **Bring** notes\n- Check [site](https://example.com)",
      to: "!wa-ana:life.local",
    },
    NOW,
    [waSource],
    undefined,
    "proposal"
  );
  expect(proposal.formatting).toEqual(["bold", "italic", "unordered_list"]);
  expect(proposal.text).toBe(
    "*Plan*\n\n- *Bring* notes\n- Check site (https://example.com)"
  );

  // Owner-typed card on plain-text platform: preserves literal text untouched
  const plainSource = source("line", [
    { ...draftSourceLine("!ana:life.local", "Test Ana"), source: "line" },
  ]);
  const typed = await resolveDraft(
    {
      channel: "line",
      text: "Keep **literal** syntax",
      to: "!ana:life.local",
    },
    NOW,
    [plainSource],
    undefined,
    "typed"
  );
  expect(typed.formatting).toBeUndefined();
  expect(typed.text).toBe("Keep **literal** syntax");

  // Agent proposal on blocked plain-text platform (sendBlocked copy): degrades cleanly ready to copy/paste
  const blockedSource = source("line", [
    { ...draftSourceLine("!ana:life.local", "Test Ana"), source: "line" },
  ]);
  if (!blockedSource.send) {
    throw new Error("expected blockedSource.send");
  }
  blockedSource.send = {
    ...blockedSource.send,
    block: () => Promise.resolve("the line bridge isn't on this Mac"),
  };
  const blocked = await resolveDraft(
    {
      channel: "line",
      text: "**Hello** see [link](https://example.com)",
      to: "!ana:life.local",
    },
    NOW,
    [blockedSource],
    undefined,
    "proposal"
  );
  expect(blocked.sendBlocked).toBe("the line bridge isn't on this Mac");
  expect(blocked.text).toBe("Hello see link (https://example.com)");

  // Full proposal-to-delivery check for plain room: `**keep**` approved as **keep** stays **keep** verbatim (never
  // double-parsed and never upgraded even if live room later gains bold).
  const plainProposal = await resolveDraft(
    {
      channel: "line",
      text: "Keep `**keep**` literal",
      to: "!ana:life.local",
    },
    NOW,
    [plainSource],
    undefined,
    "proposal"
  );
  expect(plainProposal.formatting).toBeUndefined();
  expect(plainProposal.text).toBe("Keep **keep** literal");
  const { outgoingOf } = await import("./draft-send-parts");
  const delivered = contentOf(
    outgoingOf(plainProposal, [], { preserveLiteral: false }),
    {
      features: { formatting: { bold: 2, italic: 2 } },
      syntax: "markdown",
      users: [],
    }
  );
  if (!("body" in delivered)) {
    throw new Error("expected text Matrix event");
  }
  expect(delivered.body).toBe("Keep **keep** literal");
  expect("formatted_body" in delivered).toBe(false);
});

test("a draft in a language he reads keeps no translation, whatever its agent gave; one he can't read keeps it (regression case french-draft-translated)", async () => {
  const kept = async (
    words: { bubbles?: string[]; text?: string },
    said = "Tu viens dîner avec nous demain soir ?"
  ) => {
    const draft = {
      channel: "sendnet",
      to: "Test Ana",
      ...words,
      ...(words.bubbles
        ? { translations: words.bubbles.map(() => "in English") }
        : { translation: "in English" }),
    };
    const recent: StoredDraft["recent"] = [
      {
        at: NOW.toISOString(),
        sender: { kind: "person", name: "Test Ana", ref: "person:test-ana" },
        text: said,
      },
    ];
    const left = await withoutNeedlessTranslation(draft, recent, ["en", "fr"]);
    return !(left.translation === undefined && left.translations === undefined);
  };
  expect(
    await kept({ text: "Merci, bien vu ! Je regarde ça avec elle demain." })
  ).toBe(false);
  expect(
    await kept({
      bubbles: ["Merci, bien vu !", "Je regarde ça avec elle demain matin."],
    })
  ).toBe(false);
  expect(await kept({ text: "ok" })).toBe(false);
  expect(await kept({ text: "พรุ่งนี้ไปกินข้าวกันไหม" })).toBe(true);
  expect(await kept({ text: "gracias" }, "¿Vienes mañana por la noche?")).toBe(
    true
  );
});
