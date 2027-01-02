import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { digest } from "../../../core/hash";
import {
  MESSAGE_TRANSLATIONS,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../../core/paths";
import { setSettings, settings } from "../../../core/settings";
import { cutOf, NO_DELETIONS } from "../../../memory/corrections/deletions";
import * as languages from "../../../memory/identity/languages";
import { toAppleNs } from "../../../sources/imessage/imessage";
import { imessageMessaging } from "../../../sources/imessage/imessage-chats";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import {
  AGENT,
  ARGS,
  BEN,
  callTool,
  HIS_APP,
  id,
  REF,
  SHORT,
  set,
  sources,
  steadyTokens,
  toolAnswerOf,
  translated,
  useMessagingToolsSetup,
  wa,
} from "../../../test-data/messaging-tools-test-harness";
import { writeTranslations } from "../../messaging/message-translations";
import { notHis } from "../mcp-tool";

const setupMessagingTools = useMessagingToolsSetup;
setupMessagingTools();

const ToolTextResult = z.object({
  content: z.array(z.object({ text: z.string() })).min(1),
});

test("voice-note-words-timed: read_voice_note_transcript gives the voice server's words and times as they are, his token only; a note he deleted or cut calls nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-note-"));
  const path = join(dir, "note.ogg");
  writeFileSync(path, "OggS made-up");
  wa.add(BEN, {
    at: "2026-12-09T09:20:00.000Z",
    files: [
      {
        kind: "voice",
        mime: "audio/ogg",
        name: "note.ogg",
        path,
        present: true,
        ref: `${id("5")}#1`,
        size: 12,
      },
    ],
    id: id("5"),
    kind: "voice",
    sender: "+33600000001",
    senderName: "Ben",
    text: "",
  });
  const heard = {
    durationMs: 1000,
    text: "Bonjour Ben",
    words: [
      [0, 420, 7],
      [430, 910, 4],
    ],
  };
  const asked: string[] = [];
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-token";
  const fetchImpl = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString()
      );
      asked.push(url.searchParams.get("key") ?? "");
      return Promise.resolve(Response.json(heard));
    },
    { preconnect: globalThis.fetch.preconnect }
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(fetchImpl);
  try {
    const args = { message: `msg:whatsapp|${id("5")}` };
    const agentRaw: unknown = await callTool(
      "read_voice_note_transcript",
      args,
      AGENT
    );
    expect(ToolTextResult.parse(agentRaw).content[0]?.text).toBe(
      notHis().message
    );
    const words: unknown = await toolAnswerOf(
      "read_voice_note_transcript",
      args
    );
    expect(words).toEqual(heard);
    expect(asked).toEqual([digest("sha256", "OggS made-up", 64)]);
    expectWire("read_voice_note_transcript", words);
    const ref = `msg:whatsapp|${id("5")}`;
    set.deletions({
      ...NO_DELETIONS,
      cuts: new Map([[ref, [cutOf(ref, "Bonjour Ben", 8, 11)]]]),
    });
    expect(await toolAnswerOf("read_voice_note_transcript", args)).toEqual({
      text: "",
      words: [],
    });
    set.deletions({ ...NO_DELETIONS, refs: new Set([ref]) });
    expect(await toolAnswerOf("read_voice_note_transcript", args)).toEqual({
      text: "",
      words: [],
    });
    expect(asked).toHaveLength(1);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old });
    process.env.VOICE_TOKEN = token;
    rmSync(dir, { force: true, recursive: true });
  }
});

test("read_voice_note_transcript resolves an iMessage voice note's chat from its guid", async () => {
  const dir = mkdtempSync(join(tmpdir(), "imessage-voice-note-"));
  const notePath = join(dir, "note.ogg");
  writeFileSync(notePath, "OggS imessage made-up");
  const dbPath = join(dir, "chat.db");
  const db = new Database(dbPath);
  const atNs = toAppleNs(new Date("2026-12-09T09:20:00.000Z"));
  db.run(`create table message (ROWID integer primary key, guid text, date integer, is_from_me integer default 0,
      text text, attributedBody blob, handle_id integer default 1, item_type integer default 0,
      associated_message_type integer default 0, associated_message_guid text, associated_message_emoji text,
      thread_originator_guid text, date_edited integer default 0, date_retracted integer default 0,
      message_summary_info blob, is_audio_message integer default 0, balloon_bundle_id text, payload_data blob,
      date_read integer default 0, date_delivered integer default 0, is_delivered integer default 0,
      is_read integer default 1);
    create table handle (ROWID integer primary key, id text);
    create table chat (ROWID integer primary key, chat_identifier text, display_name text, is_archived integer default 0,
      last_read_message_timestamp integer default 0);
    create table chat_message_join (chat_id integer, message_id integer, message_date integer);
    create table chat_handle_join (chat_id integer, handle_id integer);
    create table attachment (ROWID integer primary key, guid text, filename text, mime_type text, transfer_name text,
      total_bytes integer, is_sticker integer default 0, hide_attachment integer default 0,
      ck_sync_state integer default 0);
    create table message_attachment_join (message_id integer, attachment_id integer);
    insert into handle values (1, '+33600000001');
    insert into chat (ROWID, chat_identifier, display_name) values (1, '+33600000001', '');
    insert into chat_handle_join values (1, 1);`);
  db.run(
    "insert into message (ROWID, guid, date, is_audio_message) values (1, 'v1', ?, 1)",
    [atNs]
  );
  db.run("insert into chat_message_join values (1, 1, ?)", [atNs]);
  db.run(
    "insert into attachment (ROWID, guid, filename, mime_type, transfer_name, total_bytes) values (1, 'att1', ?, 'audio/ogg', 'note.ogg', 21)",
    [notePath]
  );
  db.run("insert into message_attachment_join values (1, 1)");
  db.close();
  sources.push({
    label: "iMessage",
    messaging: imessageMessaging({ path: dbPath }),
    name: "imessage",
  });
  const heard = {
    durationMs: 1000,
    text: "Salut",
    words: [[0, 380, 5]],
  };
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-token";
  const fetchImpl = Object.assign(() => Promise.resolve(Response.json(heard)), {
    preconnect: globalThis.fetch.preconnect,
  });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(fetchImpl);
  try {
    expect(
      await toolAnswerOf("read_voice_note_transcript", {
        message: "msg:imessage|imessage:v1",
      })
    ).toEqual(heard);
    expect(
      await toolAnswerOf("read_voice_note_transcript", {
        message: "msg:imessage|imessage:missing",
      })
    ).toEqual({ text: "", words: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old });
    process.env.VOICE_TOKEN = token;
    rmSync(dir, { force: true, recursive: true });
  }
});

test("adapt_message_to_chat_language writes his words in the chat's language from its style and last messages, storing nothing", async () => {
  const answer: unknown = await toolAnswerOf("adapt_message_to_chat_language", {
    ...ARGS.adapt_message_to_chat_language,
  });
  expect(translated).toHaveLength(1);
  expect(translated[0]).toMatchObject({
    into: "th",
    style: { lines: [SHORT] },
    text: "I sent it",
  });
  expectWire("adapt_message_to_chat_language", answer);
});

test("a chat page carries each received message's translation: there once made, pending while it is, none for one he reads", async () => {
  const phone = { ...HIS_APP, extra: { phone: true } };
  const his = spyOn(languages, "readOwnerLanguages").mockReturnValue(["en"]);
  const Called = z.object({ content: z.array(z.object({ text: z.string() })) });
  const Page = z.looseObject({
    messages: z.array(z.looseObject({ translation: z.unknown().optional() })),
  });
  const page = async (isHisPhone = true) => {
    const answer = Called.parse(
      await callTool(
        "read_messaging_chat_page",
        { chat: REF },
        isHisPhone ? phone : HIS_APP
      )
    );
    return Page.parse(JSON.parse(answer.content[0]?.text ?? ""));
  };
  const translations = (read: z.infer<typeof Page>) =>
    read.messages.slice(0, 3).map((m) => m.translation);
  try {
    for (const [n, text] of [
      ["6", "Are you coming to the dinner tomorrow night?"],
      ["7", "พรุ่งนี้ไปกินข้าวกันไหม"],
      ["8", "ขอโทษนะ วันนี้ฉันมาสาย"],
    ] as const) {
      wa.add(BEN, {
        at: `2026-12-09T09:2${n}:00.000Z`,
        id: id(n),
        sender: "+33600000001",
        senderName: "Ben",
        text,
      });
    }
    const pending = { into: "en", pending: true };
    // An app that is not his phone asks for nothing.
    expect(translations(await page(false))).toStrictEqual([
      undefined,
      undefined,
      undefined,
    ]);
    await Bun.sleep(5);
    expect(await Bun.file(MESSAGE_TRANSLATIONS).exists()).toBe(false);
    expect(translations(await page())).toStrictEqual([
      pending,
      pending,
      undefined,
    ]);
    await Bun.sleep(20);
    writeTranslations((db) => {
      db.query(
        "update translations set state = 'translated', text = ? where id = ?"
      ).run("Shall we have dinner tomorrow?", id("7"));
    });
    const read = await page();
    expect(translations(read)).toStrictEqual([
      pending,
      { into: "en", text: "Shall we have dinner tomorrow?" },
      undefined,
    ]);
    expectWire("read_messaging_chat_page_translated", steadyTokens(read));
  } finally {
    his.mockRestore();
    for (const f of ["", "-shm", "-wal"]) {
      rmSync(`${MESSAGE_TRANSLATIONS}${f}`, { force: true });
    }
    rmSync(MESSAGE_TRANSLATIONS_WRITTEN, { force: true });
  }
});
