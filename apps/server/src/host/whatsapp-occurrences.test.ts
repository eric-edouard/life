import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  deletedEventsOf,
  messageRefOf,
  NO_DELETIONS,
} from "../memory/deletions";
import { findMessageIn } from "../memory/find-refs";
import { sourceOf } from "../memory/sources";
import { incomingArchived, readArchivedMessageAt } from "../sources/archived";
import { whatsappEventOf } from "../sources/whatsapp";
import {
  exportFixture,
  line,
  OTHER,
  shared,
} from "../sources/whatsapp-export-fixture";
import { MESSAGE_RECEIVED, pollMessagesReceived } from "./events";

function sourceFor(f: ReturnType<typeof exportFixture>) {
  return {
    ...sourceOf("whatsapp"),
    incoming: (from?: number) =>
      incomingArchived("whatsapp", "id", from, f.archive),
    kind: "chat" as const,
    messageAt: (ref: string) =>
      readArchivedMessageAt("whatsapp", ref, f.archive),
    read: f.read,
  };
}

test("an unreadable minute-only third anchor between two identical precise replies defers the destination", () => {
  for (const unavailable of [false, true]) {
    const f = exportFixture();
    f.seed("room");
    const old = f.copy([...shared, line("09:04", "reply")]);
    expect(f.load()).toBe(1);
    const next = f.copy([
      ...shared.slice(0, 2),
      line("09:04:10", "reply"),
      line("09:04:40", "reply"),
      line("09:05:00", "new"),
    ]);
    const tried = new Set([old.hex]);
    if (unavailable) {
      const target = join(f.copies, "restored");
      renameSync(old.path, target);
      symlinkSync(`${target}.ready`, old.path);
      const result = f.run(tried);
      expect(result.added).toBe(0);
      expect(result.failed).toHaveLength(1);
      expect(tried.has(next.hex)).toBe(false);
      renameSync(target, `${target}.ready`);
    }
    expect(f.load(tried)).toBe(2);
    expect(f.load()).toBe(0);
    expect(f.values("select distinct chat from messages")).toEqual([["room"]]);
    expect(f.ids("reply")).toHaveLength(2);
  }
});

test("a late precise stanza covers one rounded repetition across a cumulative copy and restart", () => {
  for (const cumulative of [
    ["09:04", "09:04"],
    ["09:04:10", "09:04:30"],
  ]) {
    const f = exportFixture();
    f.seed("room");
    f.copy([...shared, line("09:04", "reply")]);
    expect(f.load()).toBe(1);
    const original = f.ids("reply")[0] as string;
    f.archived("late", "room", "09:04:30.125", "reply");
    f.copy([...shared, ...cumulative.map((t) => line(t, "reply"))]);
    expect(f.load()).toBe(1);
    expect(f.load()).toBe(0);
    expect(f.ids("reply")).toHaveLength(2);
    expect(f.ids("reply")).toContain("whatsapp:room/late");
    expect(findMessageIn(sourceFor(f), original)).toMatchObject({
      event: { at: "2025-03-13T09:04:30.125Z", id: "whatsapp:room/late" },
      found: true,
    });
    const bounds = (from: string, to: string) =>
      f
        .read(
          new Date(`2025-03-13T09:04:${from}Z`),
          new Date(`2025-03-13T09:04:${to}Z`)
        )
        .map((e) => e.id);
    expect(bounds("30.125", "30.126")).toEqual(["whatsapp:room/late"]);
    expect(bounds("00.000", "30.125")).toHaveLength(1);
  }
});

test("a late live stanza reaches the arrival poll and the visible quote resolves in the local bridge", async () => {
  const f = exportFixture();
  const chat = "222@g.us";
  f.seed(chat);
  f.copy([...shared, line("09:04:00", "words", OTHER)]);
  expect(f.load()).toBe(1);
  const original = f.ids("words")[0] as string;
  const descriptor = sourceFor(f);
  expect(findMessageIn(descriptor, original)).toMatchObject({
    event: { id: original },
    found: true,
  });
  const poll = (cursor: string | null) =>
    pollMessagesReceived({ arguments: {}, cursor, name: MESSAGE_RECEIVED }, [
      descriptor,
    ]);
  const first = await poll(null);
  f.archived("stanza", chat, "09:04:00.375", "words", OTHER);
  const page = await poll(first.cursor);
  const id = `whatsapp:${chat}/stanza`;
  const bridges = join(f.archive, "bridges");
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = new Database(join(bridges, "whatsapp/whatsapp.db"));
  db.run(
    "create table portal (id text, mxid text); create table whatsmeow_lid_map (lid text, pn text); create table message (id text, room_id text, mxid text)"
  );
  db.run("insert into portal values (?, '!room')", [chat]);
  db.run("insert into message values ('peer:stanza', ?, '$reply')", [chat]);
  db.close();
  const [visible] = f.ids("words");
  expect(whatsappEventOf(chat, visible ?? "", bridges)).toBe("$reply");
  expect(whatsappEventOf(chat, original, bridges)).toBeUndefined();
  expect(page.events.map((e) => [e.eventId, e.timestamp])).toEqual([
    [id, "2025-03-13T09:04:00.375Z"],
  ]);
  expect((await poll(page.cursor)).events).toEqual([]);
  f.archived("stanza", chat, "09:04:00.375", "edited words", OTHER);
  for (const ref of [original, id]) {
    const hidden = deletedEventsOf("whatsapp", f.events(), {
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("whatsapp", ref)]),
    });
    expect(hidden.some((e) => e.id === id)).toBe(false);
    expect(findMessageIn(descriptor, ref)).toMatchObject({
      event: { id, text: "edited words" },
      found: true,
    });
  }
});

test("a bounded read cannot choose between two later live stanzas in one written minute", () => {
  const f = exportFixture();
  f.seed("room");
  f.copy([...shared, line("09:04", "repeat"), line("09:05:00", "exact zero")]);
  expect(f.load()).toBe(2);
  const originals = f.ids("repeat");
  const exact = f.ids("exact zero");
  f.archived("one", "room", "09:04:10.000", "repeat");
  f.archived("two", "room", "09:04:40.000", "repeat");
  f.archived("three", "room", "09:05:30.000", "exact zero");
  expect(f.ids("repeat")).toEqual([
    ...originals,
    "whatsapp:room/one",
    "whatsapp:room/two",
  ]);
  expect(f.ids("exact zero")).toEqual([...exact, "whatsapp:room/three"]);
  const all = f.events();
  for (const [lo, hi] of [
    ["09:04:00", "09:04:20"],
    ["09:04:20", "09:04:40"],
    ["09:04:40", "09:05:00"],
  ]) {
    const from = new Date(`2025-03-13T${lo}Z`);
    const before = new Date(`2025-03-13T${hi}Z`);
    expect(f.read(from, before)).toEqual(
      all.filter(
        (e) => e.at >= from.toISOString() && e.at < before.toISOString()
      )
    );
  }
});

test("two rounded lines consume two distinct live IDs in source order even if the archive saw them in reverse", () => {
  const f = exportFixture();
  f.seed("room");
  const reply = line("09:04", "again");
  f.copy([...shared, reply, reply]);
  expect(f.load()).toBe(2);
  const originals = f.ids("again");
  f.archived("later", "room", "09:04:40.125", "again");
  f.archived("earlier", "room", "09:04:10.375", "again");
  f.copy([...shared, line("09:04:10", "again"), line("09:04:40", "again")]);
  expect(f.load()).toBe(0);
  expect(f.load()).toBe(0);
  const ids = f.ids("again");
  expect(ids).toEqual(["whatsapp:room/earlier", "whatsapp:room/later"]);
  const descriptor = sourceFor(f);
  for (const [index, original] of originals.entries()) {
    expect(findMessageIn(descriptor, original)).toMatchObject({
      event: { id: ids[index] },
      found: true,
    });
  }
});

test("a second numbered reply cannot take the stanza already present when it was imported", () => {
  const f = exportFixture();
  f.seed("room");
  const reply = line("09:04", "again");
  f.copy([...shared, reply]);
  expect(f.load()).toBe(1);
  const [first] = f.ids("again");
  f.archived("later", "room", "09:04:40.125", "again");
  f.copy([...shared, reply, reply]);
  expect(f.load()).toBe(1);
  f.archived("earlier", "room", "09:04:10.375", "again");
  expect(f.load()).toBe(0);
  expect(f.ids("again")).toEqual([
    "whatsapp:room/earlier",
    "whatsapp:room/later",
  ]);
  expect(findMessageIn(sourceFor(f), first ?? "")).toMatchObject({
    event: { id: "whatsapp:room/later" },
    found: true,
  });
});
