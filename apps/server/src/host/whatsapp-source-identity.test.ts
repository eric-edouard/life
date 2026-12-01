import { expect, test } from "bun:test";
import { renameSync } from "node:fs";
import {
  deletedEventsOf,
  messageRefOf,
  NO_DELETIONS,
} from "../memory/deletions";
import { findMessageIn } from "../memory/find-refs";
import { sourceOf } from "../memory/sources";
import { EXPORT_CITATION } from "../records/source";
import { incomingArchived, readArchivedMessageAt } from "../sources/archived";
import {
  exportFixture,
  line,
  ME,
  OTHER,
  shared,
} from "../sources/whatsapp-export-fixture";
import { MESSAGE_RECEIVED, pollMessagesReceived } from "./events";

const group = "314@g.us";
const direct = "12025550148@s.whatsapp.net";
const nativeId = (stanza: string, chat = group) => `whatsapp:${chat}/${stanza}`;
type Fixture = ReturnType<typeof exportFixture>;

function descriptor(f: Fixture) {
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

test("three native arrivals after a phone-named export keep their stanza IDs, precise clocks and original citations", async () => {
  const f = exportFixture("+1 (202) 555-0148");
  const times = ["09:01:00", "09:02:00", "09:03:00"];
  const authors = [ME, OTHER, OTHER];
  f.copy(times.map((t, i) => line(t, t, authors[i])));
  expect(f.load()).toBe(3);
  const copied = f.events().map((m) => m.id);
  const source = descriptor(f);
  const poll = (cursor: string | null) =>
    pollMessagesReceived({ arguments: {}, cursor, name: MESSAGE_RECEIVED }, [
      source,
    ]);
  const first = await poll(null);
  for (const [i, t] of times.entries()) {
    f.archived(t, direct, `${t}.125`, t, authors[i]);
  }
  const arrivals = times.map((t) => [
    nativeId(t, direct),
    `2025-03-13T${t}.125Z`,
  ]);
  const page = await poll(first.cursor);
  expect(page.events.map((e) => [e.eventId, e.timestamp])).toEqual(
    arrivals.slice(1)
  );
  expect((await poll(page.cursor)).events).toEqual([]);
  expect(f.load()).toBe(0);
  expect(f.events().map((e) => [e.id, e.at])).toEqual(arrivals);
  for (const [i, ref] of copied.entries()) {
    expect(findMessageIn(source, ref)).toMatchObject({
      event: { id: arrivals[i]?.[0] },
      found: true,
    });
  }
  expect(f.values("select count(*) from messages")).toEqual([[6]]);
});

for (const { kind, type, time } of [
  { kind: "link", time: "09:04:00.125", type: 7 },
  {
    kind: "preceding second across minute boundary",
    time: "09:03:59.125",
    type: 0,
  },
  { kind: "following second", time: "09:04:01.125", type: 0 },
]) {
  test(`a ${kind} has the same native ID and precision in either import order`, () => {
    for (const nativeFirst of [true, false]) {
      const f = exportFixture();
      f.seed(group);
      const arrive = () =>
        f.archived("native", group, time, "repeated", OTHER, type);
      if (nativeFirst) {
        arrive();
      }
      f.copy([...shared, line("09:04:00", "repeated", OTHER)]);
      expect(f.load()).toBe(nativeFirst ? 0 : 1);
      const [original] = f.ids("repeated");
      if (!nativeFirst) {
        arrive();
      }
      expect(f.load()).toBe(0);
      expect(f.ids("repeated")).toEqual([nativeId("native")]);
      for (const ref of [original, nativeId("native")]) {
        expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
          event: { at: `2025-03-13T${time}Z`, id: nativeId("native") },
          found: true,
        });
      }
    }
  });
}

test("a cumulative original and edited pair consumes its known citation exactly once", () => {
  const f = exportFixture();
  f.seed(group);
  const original = line("09:04:00", "first", OTHER);
  f.copy([...shared, original]);
  expect(f.load()).toBe(1);
  const [ref] = f.ids("first");
  f.archived("stanza", group, "09:04:00.125", "first", OTHER);
  f.archived("stanza", group, "09:04:00.125", "second", OTHER);
  expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
    event: { id: nativeId("stanza"), text: "second" },
    found: true,
  });
  f.copy([...shared, original, line("09:04:00", "second", OTHER)]);
  expect(f.load()).toBe(1);
  expect(f.load()).toBe(0);
  expect(f.ids("first")).toEqual([]);
  expect(f.ids("second")).toHaveLength(2);
  expect(f.ids("second")).toContain(nativeId("stanza"));
});

function afterDeletion(f: Fixture, deleted: string, requestedId?: string) {
  return deletedEventsOf(
    "whatsapp",
    f.read(new Date(0), undefined, requestedId),
    {
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("whatsapp", deleted)]),
    }
  ).map((e) => e.id);
}

for (const change of [
  "copy becomes inaccessible",
  "second matching stanza arrives",
]) {
  test(`a rounded export deletion stays private when its ${change}`, () => {
    const f = exportFixture();
    f.seed(group);
    const copy = f.copy([...shared, line("09:04", "same", OTHER)]);
    expect(f.load()).toBe(1);
    const [original] = f.ids("same");
    const ref = original ?? "";
    f.archived("one", group, "09:04:10.125", "same", OTHER);
    const visible = () => afterDeletion(f, ref);
    expect(visible()).not.toContain(nativeId("one"));
    if (change === "copy becomes inaccessible") {
      renameSync(copy.path, `${copy.path}.unreadable`);
    } else {
      f.archived("two", group, "09:04:40.125", "same", OTHER);
    }
    // All of these are provably different messages. An edit into the same wording is not its original.
    f.archived("elsewhere", "315@g.us", "09:04:15.000", "same", OTHER);
    f.archived("speaker", group, "09:04:15.000", "same", "Rae Finch");
    f.archived("sent", group, "09:04:15.000", "same");
    f.archived("later", group, "09:05:15.000", "same", OTHER);
    f.archived("different", group, "09:04:15.000", "different", OTHER);
    f.archived("edited", group, "09:04:15.000", "another original", OTHER);
    f.archived("edited", group, "09:04:15.000", "same", OTHER);
    f.archived("document", group, "09:04:15.000", "same", OTHER, 8);
    const safe = visible();
    for (const id of [ref, nativeId("one"), nativeId("two")]) {
      expect(safe).not.toContain(id);
    }
    for (const id of [
      nativeId("elsewhere", "315@g.us"),
      ...["speaker", "sent", "later", "different", "edited", "document"].map(
        (s) => nativeId(s)
      ),
    ]) {
      expect(safe).toContain(id);
    }
    if (change === "second matching stanza arrives") {
      expect(findMessageIn(descriptor(f), ref)).toMatchObject({
        event: { at: "2025-03-13T09:04:00.000Z", id: ref },
        found: true,
      });
      const surviving = afterDeletion(f, nativeId("one"), ref);
      expect(surviving).not.toContain(ref);
      expect(surviving).toContain(nativeId("two"));
    }
  });
}

test("two native IDs at the same second cover one exact line, whose ambiguous citation still opens its own raw record", () => {
  const f = exportFixture();
  f.seed(group);
  f.copy([...shared, line("09:04:00", "again", OTHER)]);
  expect(f.load()).toBe(1);
  const [original] = f.ids("again");
  for (const stanza of ["first", "second"]) {
    f.archived(stanza, group, "09:04:00.125", "again", OTHER);
  }
  const native = ["first", "second"].map((s) => nativeId(s));
  expect(f.ids("again").sort()).toEqual(native);
  for (const ref of [original, ...native]) {
    expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
      event: { id: ref },
      found: true,
    });
  }
  const safe = afterDeletion(f, original ?? "");
  expect(native.filter((id) => safe.includes(id))).toEqual([]);
  expect(afterDeletion(f, native[0] ?? "", original)).not.toContain(
    original ?? ""
  );
});

test("a phone in a sender label cannot identify an unnamed export's direct chat", () => {
  const f = exportFixture();
  f.copy([...shared, line("09:04:00", "reply", "+1 (202) 555-0148")]);
  expect(f.load()).toBe(4);
  const [raw] = f.ids("reply");
  f.archived("peer", direct, "09:04:00.125", "reply", "+1 (202) 555-0148");
  expect(f.ids("reply")).toEqual([raw ?? "", nativeId("peer", direct)]);
  expect(afterDeletion(f, raw ?? "")).toContain(nativeId("peer", direct));
});

test("losing one exact repeat's copy keeps both possible clocks for its privacy mask", () => {
  const f = exportFixture();
  f.seed(group);
  const repeat = line("09:04:00", "same", OTHER);
  f.copy([...shared, repeat]);
  expect(f.load()).toBe(1);
  const [first] = f.ids("same");
  const secondCopy = f.copy([...shared, repeat, repeat]);
  expect(f.load()).toBe(1);
  const second = f.ids("same").find((id) => id !== first) ?? "";
  f.archived("before", group, "09:03:59.125", "same", OTHER);
  expect(afterDeletion(f, second)).not.toContain(nativeId("before"));
  renameSync(secondCopy.path, `${secondCopy.path}.unreadable`);
  f.archived("inside", group, "09:04:40.125", "same", OTHER);
  const hidden = afterDeletion(f, second);
  expect(hidden).not.toContain(nativeId("before"));
  expect(hidden).not.toContain(nativeId("inside"));
  expect(afterDeletion(f, first ?? "")).toContain(nativeId("inside"));
});

test("an unreadable :00 citation still resolves when both possible clocks identify the sole stanza", () => {
  const f = exportFixture();
  f.seed(group);
  const copy = f.copy([...shared, line("09:04", "one", OTHER)]);
  expect(f.load()).toBe(1);
  const [ref] = f.ids("one");
  f.archived("near", group, "09:04:00.125", "one", OTHER);
  renameSync(copy.path, `${copy.path}.unavailable`);
  expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
    event: { id: nativeId("near") },
    found: true,
  });
  expect(
    f.events().find((e) => e.id === nativeId("near"))?.[EXPORT_CITATION]?.exact
  ).toBe(false);
  f.archived("later", group, "09:04:40.000", "one", OTHER);
  expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
    event: { id: ref },
    found: true,
  });
});

test("opening an export citation applies its possible deletions while the stronger native recording remains directly readable", () => {
  const f = exportFixture();
  f.seed(group);
  f.copy([...shared, line("09:04:10", "here", OTHER)]);
  expect(f.load()).toBe(1);
  const [ref] = f.ids("here");
  f.archived("precise", group, "09:04:10.125", "here", OTHER);
  f.archived("near", group, "09:04:11.125", "here", OTHER);
  expect(findMessageIn(descriptor(f), ref ?? "")).toMatchObject({
    event: { id: nativeId("precise") },
    found: true,
  });
  expect(afterDeletion(f, nativeId("near"), ref)).not.toContain(
    nativeId("precise")
  );
  expect(afterDeletion(f, nativeId("near"), nativeId("precise"))).toContain(
    nativeId("precise")
  );
});
