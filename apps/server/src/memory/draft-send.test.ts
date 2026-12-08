import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock } from "../core/clock";
import { digest } from "../core/hash";
import { logEvents, logFileOf } from "../core/log";
import { OWNER_DATA_DIR } from "../core/paths";
import type { SourceEvent } from "../records/source";
import { ME } from "../records/truth";
import type { Descriptor, Outgoing, SendPath } from "../sources/contract";
import { BRIDGES } from "../sources/matrix-homeserver";
import { StoredDraft } from "./draft";
import {
  chatTakesLinesOf,
  resolveDraft,
  sendDraft,
  unsendDraft,
  unsendLineOf,
} from "./draft-send";
import { readPeople } from "./who";

/** A chat that takes everything besides text. */
const ALL = { file: true, mentions: true, reaction: true, reply: true };

const KIT_JID = /^\d+@s\.whatsapp\.net$/;
const NOW = new Date("2026-11-18T09:00:00.000Z");
const line = (chat: string, chatName: string): SourceEvent => ({
  at: "2026-11-10T12:00:00.000Z",
  chat,
  chatName,
  fromMe: false,
  id: `${chat}:1`,
  sender: chatName,
  source: "telegram",
  text: "hi",
});

/** A made-up bridged source: Ana's two chats, one of them its bridge's room, and a group. */
const source = (
  name: string,
  events: SourceEvent[],
  opens = false,
  refusal: SendPath["refusal"] = async () => undefined,
  send: SendPath["send"] = async () => ["$ev"]
): Descriptor => ({
  kind: "chat",
  label: name,
  name: name as never,
  read: () => events,
  send: {
    block: async () =>
      name === "elsewhere" ? "elsewhere's bridge isn't on this Mac" : undefined,
    holds: (chats) => chats.filter((c) => c.startsWith("!")),
    limitMs: () => 1000,
    opens: opens
      ? async (chat) => (KIT_JID.test(chat) ? "Test Kit" : undefined)
      : undefined,
    opensHint: opens
      ? "a new person's id as <digits>@s.whatsapp.net (a group it never saw can't be opened)"
      : undefined,
    // The crew is five; a 1:1 chat is him and one other.
    people: (chat) => (chat.startsWith("!crew") ? 5 : 2),
    refusal,
    send,
    takes: () => ALL,
  },
  silentAfter: 0,
});

// Its bridge, added and linked: the made-up provisioning API says its one login is connected.
const provisioning = Bun.serve({
  fetch: () =>
    Response.json({ logins: [{ state: { state_event: "CONNECTED" } }] }),
  port: 0,
});
beforeAll(() => {
  mkdirSync(join(BRIDGES, "sendnet"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "sendnet", "config.yaml"),
    `appservice:\n  port: ${provisioning.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
});
afterAll(() => {
  provisioning.stop();
  rmSync(join(BRIDGES, "sendnet"), { force: true, recursive: true });
});

const hi = "Can you come Friday?";

test("a draft names one chat its bridge holds: a chat key, or a person with one such 1:1 chat; its name and a group's people are what his card shows", async () => {
  const sendnet = source("sendnet", [
    line("!ana:life.local", "Test Ana"),
    line("ana-export-id", "Test Ana"),
    line("!crew:life.local", "Boat crew"),
  ]);
  const read = (to: string) =>
    resolveDraft({ channel: "sendnet", text: hi, to }, NOW, [sendnet]);
  expect(await read("!crew:life.local")).toMatchObject({
    channel: "sendnet",
    chat: "!crew:life.local",
    people: 5,
    text: hi,
    to: "Boat crew",
  });
  const ana = await read("Test Ana");
  expect(ana).toMatchObject({ chat: "!ana:life.local" });
  expect(ana.people).toBeUndefined();
  await expect(read("ana-export-id")).rejects.toThrow("no chat");
  await expect(read("Nobody Known")).rejects.toThrow("no chat");
});

test("a draft is refused when asked: two chats for one person, or a source that doesn't send", async () => {
  const two = source("sendnet", [
    line("!ana:life.local", "Test Ana"),
    line("!ana2:life.local", "Test Ana"),
  ]);
  const ask = (channel: string, sources: Descriptor[]) =>
    resolveDraft({ channel, text: hi, to: "Test Ana" }, NOW, sources);
  await expect(ask("sendnet", [two])).rejects.toThrow(
    "Test Ana has 2 chats on sendnet"
  );
  const mail = { ...two, kind: "mail", name: "mail", send: undefined };
  await expect(ask("mail", [mail as Descriptor, two])).rejects.toThrow(
    "one of sendnet"
  );
  await expect(
    resolveDraft({ channel: "sendnet", to: "Test Ana" }, NOW, [two])
  ).rejects.toThrow("needs `text`");
});

// Regression case draft-1-bridge-off-copy-card.
test("with its bridge off, a text draft is still stored, its chat read from the archive alone, his to copy; anything but text is refused", async () => {
  const elsewhere = source("elsewhere", [
    line("ana-export-id", "Test Ana"),
    line("!ana:life.local", "Test Ana"),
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

test("a draft to copy is never sent, even once its bridge is back", async () => {
  const sent: unknown[] = [];
  const back = source(
    "elsewhere",
    [line("!ana:life.local", "Test Ana")],
    false,
    async () => undefined,
    (...a) => {
      sent.push(a);
      return Promise.resolve(["$sent"]);
    }
  );
  const stored = await resolveDraft(
    { channel: "elsewhere", text: hi, to: "Test Ana" },
    NOW,
    [back]
  );
  const online = {
    ...back,
    send: { ...back.send, block: async () => undefined },
  } as Descriptor;
  await expect(
    sendDraft(stored, "dec_000000000009", { since: NOW }, [online])
  ).rejects.toThrow("his to copy");
  expect(sent).toHaveLength(0);
});

test("a chat that doesn't exist yet opens by its id when the source can open it; a group it never saw, or a name, doesn't", async () => {
  const wa = source("whatsapp", [line("!ana:life.local", "Test Ana")], true);
  const read = (to: string) =>
    resolveDraft({ channel: "whatsapp", text: hi, to }, NOW, [wa]);
  expect(await read("66123456@s.whatsapp.net")).toEqual({
    channel: "whatsapp",
    chat: "66123456@s.whatsapp.net",
    recent: [],
    text: hi,
    to: "Test Kit (66123456@s.whatsapp.net)",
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

const ana = (over: Partial<SourceEvent> = {}) => ({
  ...line("!ana:life.local", "Test Ana"),
  id: "sendnet:!ana:life.local/$e1",
  sender: "ana-handle",
  text: "x".repeat(400),
  ...over,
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
  const was = readFileSync(file, "utf8");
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
    file: { kind: "photo", name: "boat.jpg" },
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
    { at: "2026-11-12T12:00:00.000Z", text: "two" },
    {
      at: "2026-11-13T12:00:00.000Z",
      file: { kind: "pdf", name: "menu.pdf" },
    },
    { at: "2026-11-14T12:00:00.000Z", text: "four" },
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

test("a mention names a sender who wrote in the chat, never him", async () => {
  const net = source("sendnet", [
    ana(),
    ana({ fromMe: true, id: "m2", sender: "me" }),
  ]);
  const base = { channel: "sendnet", text: "Hi @Ana", to: "Test Ana" };
  const ok = await resolveDraft(
    { ...base, mentions: [{ name: "Ana", sender: "ana-handle" }] },
    NOW,
    [net]
  );
  expect(ok.mentions).toEqual([{ name: "Ana", sender: "ana-handle" }]);
  await Promise.all(
    ["someone-else", "me"].map((sender) =>
      expect(
        resolveDraft({ ...base, mentions: [{ name: "Ana", sender }] }, NOW, [
          net,
        ])
      ).rejects.toThrow("never wrote in Test Ana")
    )
  );
});

/** A made-up file on disk. */
const fileWith = (bytes: string, name = "menu.txt") => {
  const dir = join(tmpdir(), `draft-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return { dir, path };
};

// Regression case (5 Dec 2026 review): a link named link.txt was stamped "link.txt" while its target's bytes went:
// the card named one file and sent another. The name is the real file's now.
test("a file is stamped by its real path, its real name, size, type and digest; one that isn't a file, or that the chat refuses, is refused", async () => {
  const seen: Parameters<SendPath["refusal"]>[0][] = [];
  const net = source("sendnet", [ana()], false, (d) => {
    seen.push(d);
    return Promise.resolve(
      d.files?.some((f) => f.mime === "image/png")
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
  expect(new TextDecoder().decode(seen[0]?.files?.[0]?.bytes)).toBe(
    "lunch menu"
  );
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

test("the send reads the file again, and sends only the bytes he saw: a file changed since, or gone, sends nothing", async () => {
  const sent: Parameters<SendPath["send"]>[] = [];
  const net = source(
    "sendnet",
    [ana()],
    false,
    async () => undefined,
    (...a) => {
      sent.push(a);
      return Promise.resolve(["$sent"]);
    }
  );
  const { dir, path } = fileWith("lunch menu");
  const second = fileWith("the bill", "bill.txt");
  const stored = await resolveDraft(
    {
      channel: "sendnet",
      files: [path, second.path],
      text: hi,
      to: "Test Ana",
    },
    NOW,
    [net]
  );
  expect(
    await sendDraft(stored, "dec_000000000001", { since: NOW }, [net])
  ).toEqual(["$sent"]);
  expect(sent[0]?.[0]).toMatchObject({
    chat: "!ana:life.local",
    files: [
      { mime: "text/plain", name: "menu.txt" },
      { mime: "text/plain", name: "bill.txt" },
    ],
    text: hi,
  });
  expect(new TextDecoder().decode(sent[0]?.[0].files?.[1]?.bytes)).toBe(
    "the bill"
  );
  expect(sent[0]?.[1]).toBe("dec_000000000001");
  // Either file changed sends nothing: the second here.
  writeFileSync(second.path, "another bill");
  await expect(
    sendDraft(stored, "dec_000000000002", { since: NOW }, [net])
  ).rejects.toThrow("not sent: the file changed since the card was asked");
  rmSync(second.path);
  await expect(
    sendDraft(stored, "dec_000000000003", { since: NOW }, [net])
  ).rejects.toThrow("not sent: the file is gone");
  expect(sent).toHaveLength(1);
  rmSync(dir, { force: true, recursive: true });
  rmSync(second.dir, { force: true, recursive: true });
});

test("the chat's refusal is asked again at the send; a stored draft without a chat sends nothing", async () => {
  let refuse: string | undefined;
  let sends = 0;
  const net = source(
    "sendnet",
    [ana()],
    false,
    async () => refuse,
    () => {
      sends += 1;
      return Promise.resolve(["$ev"]);
    }
  );
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  refuse = "this chat takes no replies";
  await expect(
    sendDraft(stored, "dec_000000000004", { since: NOW }, [net])
  ).rejects.toThrow("not sent: this chat takes no replies");
  // A card asked before a reaction had to be one emoji reads, and sends nothing.
  refuse = undefined;
  await expect(
    sendDraft(
      { ...stored, onMessage: ana().id, reaction: "OK", text: undefined },
      "dec_000000000006",
      { since: NOW },
      [net]
    )
  ).rejects.toThrow("not sent: a reaction is one emoji");
  expect(sends).toBe(0);
  const { chat: _, ...asked } = stored;
  await expect(
    sendDraft(asked, "dec_000000000005", { since: NOW }, [net])
  ).rejects.toThrow("no chat to send into");
});

test("a mail draft has no chat: its addresses as given, and a reply quotes the mail it answers with its subject", async () => {
  const sent: Outgoing[] = [];
  const mail: Descriptor = {
    ...source("mail", [
      {
        ...line("thread-1", "Friday?"),
        id: "mail:abc@mail.example.com",
        sender: "ana@example.com",
        text: `Friday?\n${"y".repeat(400)}`,
      },
      {
        ...line("thread-1", "Friday?"),
        at: "2026-11-11T12:00:00.000Z",
        id: "mail:other@mail.example.com",
        sender: "bo@example.com",
        text: `Friday?\nCode 424242 ${"z".repeat(300)} is your OTP`,
      },
      {
        ...line("thread-1", "Friday?"),
        fromMe: true,
        id: "mail:mine@mail.example.com",
        sender: "me@example.com",
        text: "Friday?\nHow about Friday?",
      },
      {
        ...line("thread-2", "OTP 123456"),
        id: "mail:code@mail.example.com",
        sender: "bo@example.com",
        text: "OTP 123456\nHere it is",
      },
    ]),
    kind: "mail",
    send: {
      block: async () => undefined,
      holds: () => [],
      limitMs: () => 1000,
      refusal: (d) => {
        sent.push(d);
        return Promise.resolve(undefined);
      },
      send: async () => ["g1"],
      takes: () => ALL,
    },
  } as Descriptor;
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
  expect(await sendDraft(reply, "t", { since: NOW }, [mail])).toEqual(["g1"]);
});

test("a message in the chat since the card (theirs or his own) sends nothing; one before it does not; steps come in order; mail skips the check", async () => {
  const asked = new Date("2026-11-18T09:00:00.000Z");
  const at = (iso: string, fromMe = false): SourceEvent => ({
    ...ana(),
    at: iso,
    fromMe,
    id: iso,
  });
  const steps: string[] = [];
  const sent: string[] = [];
  const net = (events: SourceEvent[]) =>
    source(
      "sendnet",
      events,
      false,
      async () => undefined,
      (_d, _txn, handed) => {
        handed?.();
        sent.push("went");
        return Promise.resolve(["$ev"]);
      }
    );
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net([ana()])]
  );
  const opts = { onStep: (x: string) => steps.push(x), since: asked };
  for (const late of [
    at("2026-11-18T09:05:00.000Z"),
    at("2026-11-18T09:05:00.000Z", true),
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: two refusals, in order
    await expect(sendDraft(stored, "t1", opts, [net([late])])).rejects.toThrow(
      "not sent: someone wrote in"
    );
  }
  expect(sent).toEqual([]);
  expect(steps).toEqual([]);
  // The refusal carries the message it found, for the card.
  const refusal = await sendDraft(stored, "t3", opts, [
    net([at("2026-11-18T09:05:00.000Z")]),
  ]).catch((e) => e);
  expect(refusal.wrote).toMatchObject({
    at: "2026-11-18T09:05:00.000Z",
    by: "Test Ana",
  });
  expect(
    await sendDraft(stored, "t2", opts, [net([at("2026-11-18T08:59:00.000Z")])])
  ).toEqual(["$ev"]);
  expect(steps).toEqual(["chat_checked", "handed", "confirmed"]);
  // After his last attempt that went nowhere, only what is newer blocks.
  expect(
    await sendDraft(
      stored,
      "t3",
      { since: new Date("2026-11-18T09:10:00.000Z") },
      [net([at("2026-11-18T09:05:00.000Z")])]
    )
  ).toEqual(["$ev"]);
});

test("a send that can never go says so: the file gone, the chat's refusal, a channel that is off", async () => {
  const net = source("sendnet", [ana()], false, async () => undefined);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  const off = await sendDraft(stored, "t", { since: NOW }, []).catch((e) => e);
  expect(off).toMatchObject({ canRetry: false });
  const blocked = source("sendnet", [ana()], false);
  blocked.send = {
    ...(blocked.send as SendPath),
    block: async () => "the bridge is down",
  };
  const later = await sendDraft(stored, "t", { since: NOW }, [blocked]).catch(
    (e) => e
  );
  expect(later.message).toBe("not sent: the bridge is down");
  expect(later.canRetry).toBeUndefined();
});

// 19 Nov 2026 (review A, B4): the archive read throwing (busy) was stored as a raw error, read as "may have gone".
test("a failure before the hand-off is not sent, whatever it says: the archive's read throwing sends nothing", async () => {
  const send = mock(async () => ["$ev"]);
  const net = source("sendnet", [ana()], false, undefined, send);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [net]
  );
  Object.assign(net, {
    read: () => {
      throw new Error("database is locked");
    },
  });
  const failed = (await sendDraft(stored, "t", { since: NOW }, [net]).catch(
    (e: unknown) => e
  )) as Error;
  expect(failed.message).toContain("not sent: sendnet can't be read now");
  expect(send).not.toHaveBeenCalled();
});

test("each try of a send is one `draft.send` line: its outcome and channel, never the chat or the error's words", async () => {
  const day = logFileOf(clock().toISOString());
  const before = logEvents(day, "draft.send").length;
  const sent = source("sendnet", [ana()], false);
  const stored = await resolveDraft(
    { channel: "sendnet", text: hi, to: "Test Ana" },
    NOW,
    [sent]
  );
  await sendDraft(stored, "dec_a", { since: NOW }, [sent]);
  const lost = source("sendnet", [ana()], false, undefined, () =>
    Promise.reject(new Error("bridge went quiet"))
  );
  await sendDraft(stored, "dec_b", { since: NOW }, [lost]).catch(() => null);
  await sendDraft(stored, "dec_c", { since: NOW }, []).catch(() => null);
  const lines = logEvents(day, "draft.send").slice(before);
  expect(lines).toMatchObject([
    { channel: "sendnet", id: "dec_a", ok: true, outcome: "sent" },
    { id: "dec_b", ok: false, outcome: "may have gone" },
    { id: "dec_c", ok: false, outcome: "not sent" },
  ]);
  expect(JSON.stringify(lines)).not.toContain("Ana");
});

test("Undo of a send: only a path that deletes, inside the window it says; a path that can't (iMessage, mail) offers none and nothing is tried", async () => {
  const deleted: string[] = [];
  const base = source("telegram", []);
  const deleting = {
    ...base,
    send: {
      ...base.send,
      unsend: (_chat: string, id: string) => {
        deleted.push(id);
        return Promise.resolve();
      },
      unsendLine: (_chat: string, sentAt: string, now: Date) =>
        now.getTime() - Date.parse(sentAt) < 60_000
          ? "Deleted for both"
          : undefined,
    } as SendPath,
  } as Descriptor;
  const d = {
    channel: "telegram",
    chat: "!ana",
    text: "hi",
    to: "Ana",
  } as StoredDraft;
  const at = clock().toISOString();
  expect(unsendLineOf(d, at, clock(), [deleting])).toBe("Deleted for both");
  expect(unsendLineOf(d, at, clock(), [base])).toBeUndefined();
  const old = new Date(clock().getTime() - 120_000).toISOString();
  expect(unsendLineOf(d, old, clock(), [deleting])).toBeUndefined();
  await expect(unsendDraft(d, ["ev1"], old, [deleting])).rejects.toThrow(
    "not deleted"
  );
  await expect(unsendDraft(d, ["ev1"], at, [base])).rejects.toThrow(
    "not deleted"
  );
  expect(deleted).toEqual([]);
  await unsendDraft(d, ["ev1"], at, [deleting]);
  expect(deleted).toEqual(["ev1"]);
  // A draft sent as several messages: each deleted, the last first.
  await unsendDraft(d, ["ev2", "ev3"], at, [deleting]);
  expect(deleted).toEqual(["ev1", "ev3", "ev2"]);
  // A delete failing partway says how many parts went: the first, the card's message, stays.
  const partly = {
    ...deleting,
    send: {
      ...deleting.send,
      unsend: (_chat: string, id: string) =>
        id === "ev4"
          ? Promise.reject(new Error("not deleted: too old"))
          : Promise.resolve(),
    } as SendPath,
  } as Descriptor;
  await expect(unsendDraft(d, ["ev4", "ev5"], at, [partly])).rejects.toThrow(
    "not deleted: too old (1 of its 2 parts were deleted)"
  );
});

test("an edit names his own message still in the chat: anyone else's, or one gone, is refused", async () => {
  const sendnet = source("sendnet", [
    line("!ana:life.local", "Test Ana"),
    { ...line("!ana:life.local", "Test Ana"), fromMe: true, id: "mine" },
  ]);
  const edit = (replacesMessage: string) =>
    resolveDraft(
      { channel: "sendnet", replacesMessage, text: hi, to: "!ana:life.local" },
      NOW,
      [sendnet]
    );
  expect(await edit("mine")).toMatchObject({
    replacesMessage: "mine",
    text: hi,
  });
  await expect(edit("!ana:life.local:1")).rejects.toThrow(
    "isn't a message of his"
  );
  await expect(edit("gone")).rejects.toThrow("isn't a message of his");
});
