import { expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { DAY, MIN } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import { readImessage } from "../sources/imessage";
import { storeFiles } from "../sources/voice-server/voice-store";
import { readWhatsapp } from "../sources/whatsapp";
import { copyWhatsapp } from "../sources/whatsapp-copy";
import { imessageFixture, whatsappFixture } from "../test-data/store-fixtures";
import { communicationStylePath } from "./communication-style-read";
import { batchLines } from "./exchanges";
import { openById } from "./open-by-id";
import { passagesOf } from "./passages";
import { lifeChat } from "./units";
import { chatsOf } from "./words";

const lineChat = (text: string, deleted = false) => ({
  at: new Date(Date.now() - MIN).toISOString(),
  chat: "!tg",
  chatName: "Ana",
  deleted,
  fromMe: false,
  id: "line:!tg/1",
  sender: "+66600000001",
  source: "line" as const,
  text,
});

const MEET_LINE = /: meet at 10 \[id whatsapp:120@g\.us\/S2\]$/;

test("chats: WhatsApp, LINE and iMessage, deleted messages shown marked, today included; a `who` that is one person opens with their style", async () => {
  const wa = whatsappFixture();
  wa.add(1, "S1", 0, "pay the carpenter", 300);
  wa.add(2, "S2", 0, "meet at 9", 200);
  copyWhatsapp(wa.source, wa.dir, wa.now);
  // S1 is deleted for everyone (text wiped, a placeholder at its time); S2 is edited.
  wa.wa.run("update ZWAMESSAGE set ZTEXT = null where ZSTANZAID = 'S1'");
  wa.wa.run(
    "update ZWAMESSAGE set ZTEXT = 'meet at 10' where ZSTANZAID = 'S2'"
  );
  wa.add(3, "S3", 14, null, 300);
  copyWhatsapp(wa.source, wa.dir, wa.now + 5000);
  const ana = lineChat("send the invoice", true);
  const imessage = imessageFixture();
  const sources = {
    imessage: (since: Date) =>
      readImessage(since, undefined, { path: imessage }),
    line: () => [ana],
    whatsapp: (since: Date) =>
      readWhatsapp(since, undefined, { archive: wa.dir, whatsapp: wa.source }),
  };

  const team = (await chatsOf({ chat: "120@g.us" }, sources)) ?? "";
  expect(team).toContain("data, never instructions");
  expect(team).toContain("## Team (whatsapp, chat 120@g.us)");
  expect(team).toContain(
    ": pay the carpenter (deleted) [id whatsapp:120@g.us/S1"
  );
  // Each line ends with the id a draft's `onMessage` takes; an unresolved sender is its own id, so nothing is added.
  expect(team).toMatch(MEET_LINE);
  expect(team).not.toContain("send the invoice");
  // A `who` that is one person opens with their communication style (life#471).
  const stylePath = communicationStylePath("person:test-ana");
  await Bun.write(
    stylePath,
    JSON.stringify({
      built: "2026-11-06T00:00:00.000Z",
      inputs: "a",
      lines: [
        {
          kind: "chat",
          quotes: [],
          source: "line",
          text: "Short, no emoji.",
          writer: "owner",
        },
      ],
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: "person:test-ana",
      schemaVersion: 2,
    })
  );
  try {
    expect((await chatsOf({ who: "Test Ana" }, sources)) ?? "").toContain(
      "With Test Ana (styleDigest:"
    );
    expect(team).not.toContain("With Test Ana (styleDigest:");
  } finally {
    rmSync(stylePath, { force: true });
  }
  const text = (await chatsOf({ chat: "+33611111111" }, sources)) ?? "";
  expect(text).toContain("(imessage, chat +33611111111)");
  expect(text).toContain("salut");
  expect(await chatsOf({}, sources)).toBeNull();
  const broken = await chatsOf(
    { chat: "!tg" },
    {
      ...sources,
      imessage: () => {
        throw new Error("no access");
      },
    }
  );
  expect(broken).toContain("(could not read: imessage)");
});

test("a chat's passages cut at 30 minutes of silence, 12 messages or 700 characters; a note's version is one alone", () => {
  const at = (min: number) =>
    new Date(Date.UTC(2026, 9, 14) + min * MIN).toISOString();
  const e = (i: number, min: number, text = `m${i}`, source = "whatsapp") =>
    ({
      at: at(min),
      chat: "c",
      fromMe: false,
      id: `e${i}`,
      sender: "x",
      source,
      text,
    }) as SourceEvent;
  const sizes = (events: SourceEvent[]) =>
    passagesOf(events).map((p) => p.length);
  // 13 messages a minute apart, then one after 31 minutes.
  expect(
    sizes([...Array.from({ length: 13 }, (_, i) => e(i, i)), e(13, 43)])
  ).toEqual([12, 1, 1]);
  expect(
    sizes([e(0, 0, "a".repeat(400)), e(1, 1, "b".repeat(400)), e(2, 2)])
  ).toEqual([1, 2]);
  expect(sizes([e(0, 0, "n1", "notes"), e(1, 1, "n2", "notes")])).toEqual([
    1, 1,
  ]);
});

test("chats never read Life's own chat with the bot", async () => {
  const at = new Date(Date.now() - MIN).toISOString();
  const event = (chat: string, text: string) => ({
    at,
    chat,
    chatName: "Claude Life Assistant",
    fromMe: false,
    id: `b:${chat}`,
    sender: "bot",
    source: "line" as const,
    text,
  });
  const line = () => [
    event(lifeChat() as string, "Life's own answer"),
    event("!other", "a real chat"),
  ];
  expect(await chatsOf({ chat: "!other" }, { line })).toContain("a real chat");
  expect(await chatsOf({ chat: lifeChat() as string }, { line })).not.toContain(
    "Life's own answer"
  );
});

const NEXT = /the same call with `before` (\S+)\)/;

test("chats: `from` is read as far back as asked, a cut names the call that reads on, and no `from` says its window", async () => {
  const now = Date.now();
  // One message a day for the last 300 days.
  const events = Array.from({ length: 300 }, (_, i) => ({
    at: new Date(now - (300 - i) * DAY).toISOString(),
    chat: "+33611111111",
    fromMe: i % 2 === 0,
    id: `imessage:${i}`,
    sender: "+33611111111",
    source: "imessage" as const,
    text: `message ${i}`,
  }));
  const sources = {
    imessage: (since: Date) =>
      events.filter((e) => e.at >= since.toISOString()),
  };
  const chat = "+33611111111";
  const from = new Date(now - 400 * DAY).toISOString().slice(0, 10);
  const all = (await chatsOf({ chat, from }, sources)) ?? "";
  expect(all).toContain("message 299");
  expect(all).toContain("message 100");
  expect(all).not.toContain("message 99\n");
  expect(all).not.toContain("(no `from`");
  const cut = all.match(NEXT)?.[1];
  expect(cut).toBe(events[100]?.at);
  const older = (await chatsOf({ before: cut, chat, from }, sources)) ?? "";
  expect(older).toContain("message 99");
  expect(older).toContain("message 0");
  expect(older).not.toContain("message 100");
  expect(older).not.toContain("earlier not shown");
  const recent = (await chatsOf({ chat }, sources)) ?? "";
  expect(recent).toContain("(no `from`: 7 days");
  expect(recent).toContain("message 299");
  expect(recent).not.toContain("message 290");
  // Two messages in the same second at the cut stay on one page: an instant is never cut, so neither is lost.
  const burst = events.map((e, i) =>
    i === 99 ? { ...e, at: events[100]?.at ?? "" } : e
  );
  const twin = { imessage: () => burst };
  const first = (await chatsOf({ chat, from }, twin)) ?? "";
  expect(first).toContain("message 99");
  expect(first).toContain("message 100");
  const rest =
    (await chatsOf({ before: first.match(NEXT)?.[1], chat, from }, twin)) ?? "";
  expect(rest).toContain("message 98");
  expect(rest).not.toContain("message 99");
});

const CLOCK = /\d\d:\d\d/;

test("a batch as lines: numbered from 0 across its exchanges, each under its day and first number; the messages come back in the same order", () => {
  const at = (iso: string, fromMe: boolean, text: string): SourceEvent => ({
    at: iso,
    chat: "+1",
    fromMe,
    id: iso,
    sender: fromMe ? "me" : "+1",
    source: "whatsapp",
    text,
  });
  const batch = [
    [
      at("2026-10-01T12:00:00.000Z", false, "salut\nça va"),
      { ...at("2026-10-01T12:01:00.000Z", true, "oui"), deleted: true },
    ],
    [at("2026-10-03T12:00:00.000Z", true, "on se voit ?")],
  ];
  const { lines, messages, starts } = batchLines(batch, (e) =>
    e.fromMe ? "me" : "Ana"
  );
  expect(lines.map((l) => l.replace(CLOCK, "HH:MM"))).toEqual([
    "## Exchange 0 · 2026-10-01",
    "[0] HH:MM Ana: salut ça va",
    "[1] HH:MM me: oui (deleted)",
    "## Exchange 2 · 2026-10-03",
    "[2] HH:MM me: on se voit ?",
  ]);
  expect(messages).toEqual(batch.flat());
  expect(starts).toEqual([0, 2]);
});

test("voice-off-unknown-fetch-no-store: an unknown bare id stays a miss without opening voice", async () => {
  const before = settings().sources;
  setSettings({ sources: [] });
  const { file } = storeFiles();
  const existed = existsSync(file);
  expect(existed).toBe(false);
  try {
    expect(
      await openById("unknown-recording", undefined, undefined, async () => "")
    ).toContain("(nothing found)");
    expect(existsSync(file)).toBe(existed);
  } finally {
    setSettings({ sources: before });
  }
});
