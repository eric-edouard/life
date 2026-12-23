import { expect, test } from "bun:test";

import { z } from "zod";

import { iso } from "../core/clock";
import { readPeople } from "../memory/people/read-people";
import type { SourceEvent } from "../records/source";
import type { ListenedSource } from "./events";
import { readMessageEvents } from "./events";

let seq = 0;

const replayEvent = (over: Partial<SourceEvent> = {}): SourceEvent => {
  seq += 1;
  return {
    at: new Date(Date.UTC(2026, 10, 8, 9, seq)).toISOString(),
    chat: "Test Ana",
    fromMe: false,
    id: `whatsapp:r${seq}`,
    sender: "Test Ana",
    source: "whatsapp",
    text: "hello",
    ...over,
  };
};

const replaySourceOf = (list: SourceEvent[], cap?: number): ListenedSource => ({
  incoming: (from?: number) => {
    const rows =
      from === undefined
        ? []
        : list
            .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
            .filter((r) => r.row >= from);
    return {
      end: list.length + 1,
      rows: cap === undefined ? rows : rows.slice(0, cap),
    };
  },
  kind: "chat",
  label: "whatsapp",
  name: "whatsapp",
  read: (since: Date) => list.filter((e) => e.at >= since.toISOString()),
  onMap: false,
  silentAfter: 0,
});

/** Decodes a base64url cursor payload to inspect backward-compatibility and `__replay` presence. */
const decodeRawCursor = (cursor: string): Record<string, unknown> =>
  z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));

test("fallbackSince zero-end replay delivers replayed rows, does not loop on next poll, then delivers live row at rowid 0", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const replayed = [
    replayEvent({ at: "2026-11-08T09:01:00.000Z", id: "wa:r1" }),
    replayEvent({ at: "2026-11-08T09:02:00.000Z", id: "wa:r2" }),
  ];
  const live: SourceEvent[] = [];
  const source: ListenedSource = {
    incoming: (from?: number) => ({
      end: live.length,
      rows:
        from === undefined
          ? []
          : live
              .map((e, i) => ({ at: e.at, id: e.id, row: i }))
              .filter((r) => r.row >= from),
    }),
    kind: "chat",
    label: "whatsapp",
    name: "whatsapp",
    read: (s: Date) =>
      [...replayed, ...live].filter((e) => e.at >= s.toISOString()),
    onMap: false,
    silentAfter: 0,
  };

  const first = await readMessageEvents(
    null,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(first.items).toEqual(["wa:r1", "wa:r2"]);
  expect(first.hasMore).toBe(false);
  expect(decodeRawCursor(first.cursor)).toEqual({ whatsapp: 0 });

  // Next poll with no live arrivals must not loop or re-deliver replayed rows.
  const second = await readMessageEvents(
    first.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(second.items).toEqual([]);
  expect(second.hasMore).toBe(false);

  // Live row arriving at rowid 0 is delivered once.
  live.push(replayEvent({ at: "2026-11-08T09:03:00.000Z", id: "wa:live0" }));
  const third = await readMessageEvents(
    second.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(third.items).toEqual(["wa:live0"]);
  expect(third.hasMore).toBe(false);
  expect(decodeRawCursor(third.cursor)).toEqual({ whatsapp: 1 });
});

test("fallbackSince multi-page replay handles filtered rows and removes __replay when done", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const list = [
    replayEvent({ at: "2026-11-08T09:01:00.000Z", id: "wa:1", text: "keep" }),
    replayEvent({ at: "2026-11-08T09:02:00.000Z", id: "wa:2", text: "skip" }),
    replayEvent({ at: "2026-11-08T09:03:00.000Z", id: "wa:3", text: "keep" }),
    replayEvent({ at: "2026-11-08T09:04:00.000Z", id: "wa:4", text: "skip" }),
    replayEvent({ at: "2026-11-08T09:05:00.000Z", id: "wa:5", text: "keep" }),
    replayEvent({ at: "2026-11-08T09:06:00.000Z", id: "wa:6", text: "skip" }),
  ];
  const source = replaySourceOf(list);

  const p1 = await readMessageEvents(
    null,
    2,
    people,
    (m, e) => (e.text === "keep" ? m.id : null),
    [source],
    since
  );
  expect(p1.items).toEqual(["wa:1", "wa:3"]);
  expect(p1.hasMore).toBe(true);
  expect(decodeRawCursor(p1.cursor).__replay).toEqual({
    whatsapp: {
      afterAt: "2026-11-08T09:03:00.000Z",
      afterId: "wa:3",
      realEnd: list.length + 1,
    },
  });

  const p2 = await readMessageEvents(
    p1.cursor,
    2,
    people,
    (m, e) => (e.text === "keep" ? m.id : null),
    [source],
    since
  );
  expect(p2.items).toEqual(["wa:5"]);
  expect(p2.hasMore).toBe(false);
  expect(decodeRawCursor(p2.cursor)).toEqual({ whatsapp: list.length + 1 });
});

test("fallbackSince replay orders mixed-case IDs consistently across page boundaries", async () => {
  const people = await readPeople();
  const atSame = "2026-11-08T09:05:00.000Z";
  const list = [
    replayEvent({ at: atSame, id: "wa:z1" }),
    replayEvent({ at: atSame, id: "wa:B1" }),
    replayEvent({ at: atSame, id: "wa:a1" }),
    replayEvent({ at: atSame, id: "wa:Z1" }),
  ];
  const source = replaySourceOf(list);

  const p1 = await readMessageEvents(
    null,
    2,
    people,
    (m) => m.id,
    [source],
    "2026-11-08T09:00:00.000Z"
  );
  const p2 = await readMessageEvents(
    p1.cursor,
    2,
    people,
    (m) => m.id,
    [source],
    "2026-11-08T09:00:00.000Z"
  );
  expect(p1.items).toEqual(["wa:B1", "wa:Z1"]);
  expect(p1.hasMore).toBe(true);
  expect(p2.items).toEqual(["wa:a1", "wa:z1"]);
  expect(p2.hasMore).toBe(false);
  expect(decodeRawCursor(p2.cursor)).toEqual({ whatsapp: list.length + 1 });
});

test("fallbackSince replay excludes a late-arriving older-timestamp live message so live read delivers it once", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const list = [
    replayEvent({ at: "2026-11-08T09:01:00.000Z", id: "wa:r1" }),
    replayEvent({ at: "2026-11-08T09:05:00.000Z", id: "wa:r2" }),
    replayEvent({ at: "2026-11-08T09:15:00.000Z", id: "wa:r3" }),
  ];
  const source = replaySourceOf(list);

  const p1 = await readMessageEvents(
    null,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p1.items).toEqual(["wa:r1"]);
  expect(p1.hasMore).toBe(true);

  // Late-arriving message with an older timestamp between r2 and r3 lands at rowid = realEnd (4).
  list.push(replayEvent({ at: "2026-11-08T09:10:00.000Z", id: "wa:late" }));

  const p2 = await readMessageEvents(
    p1.cursor,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p2.items).toEqual(["wa:r2"]);

  const p3 = await readMessageEvents(
    p2.cursor,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p3.items).toEqual(["wa:r3"]);
  expect(decodeRawCursor(p3.cursor)).toEqual({ whatsapp: 4 });

  // Live read picks up the late arrival once.
  const p4 = await readMessageEvents(
    p3.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p4.items).toEqual(["wa:late"]);
  expect(p4.hasMore).toBe(false);
});

test("fallbackSince replay pages incoming() past the 501-row cap so >501 live arrivals during replay never duplicate", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const baseMs = Date.parse("2026-11-08T09:01:00.000Z");
  const list: SourceEvent[] = [
    replayEvent({ at: iso(baseMs), id: "wa:r1" }),
    replayEvent({ at: iso(baseMs + 1000), id: "wa:r2" }),
    replayEvent({ at: iso(baseMs + 2000), id: "wa:r3" }),
  ];
  const cappedSource = replaySourceOf(list, 501);

  const delivered: string[] = [];
  const p1 = await readMessageEvents(
    null,
    1,
    people,
    (m) => m.id,
    [cappedSource],
    since
  );
  delivered.push(...p1.items);
  expect(p1.items).toEqual(["wa:r1"]);

  // 550 newer live messages arrive while replay is in progress (exceeding the 501-row incoming cap).
  for (let i = 0; i < 550; i += 1) {
    list.push(
      replayEvent({
        at: iso(baseMs + 10_000 + i * 1000),
        id: `wa:live-${String(i).padStart(3, "0")}`,
      })
    );
  }

  let cur = p1.cursor;
  let { hasMore } = p1;
  for (let steps = 0; hasMore && steps < 20; steps += 1) {
    const max = steps < 2 ? 1 : 500;
    const page = await readMessageEvents(
      cur,
      max,
      people,
      (m) => m.id,
      [cappedSource],
      since
    );
    delivered.push(...page.items);
    cur = page.cursor;
    hasMore = page.hasMore;
  }

  expect(hasMore).toBe(false);
  expect(delivered).toHaveLength(553);
  expect(new Set(delivered).size).toBe(553);
  expect(delivered.slice(0, 3)).toEqual(["wa:r1", "wa:r2", "wa:r3"]);
  expect(delivered[3]).toBe("wa:live-000");
  expect(delivered.at(-1)).toBe("wa:live-549");
  expect(decodeRawCursor(cur)).toEqual({ whatsapp: list.length + 1 });
});
