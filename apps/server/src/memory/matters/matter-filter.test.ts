import { expect, test } from "bun:test";
import { DAY } from "../../core/clock";
import type { Matter } from "../../records/matter-version";
import { matterPolicyHash, type OwnerInstruction } from "../instructions";
import {
  chunkCharsOf,
  chunksOf,
  MAX_CHUNK_CHARS,
  MAX_CHUNK_ITEMS,
} from "./matter-arrival";
import { openIndexOf } from "./matter-candidates";
import {
  MAX_MATTERS_PER_CALL,
  type MatterBatchItem,
  relevantMattersOf,
  shouldBypassFilter,
  subjectOfMatter,
} from "./matter-filter";

const NOW = new Date("2026-12-03T12:00:00.000Z");

const matterOf = (n: number, o: Partial<Matter> = {}): Matter => ({
  areas: [],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: `Goal ${n}`,
  id: `matter_${String(n).padStart(12, "0")}`,
  impact: "medium",
  materialChange: "none",
  matterKey: `key-${n}`,
  nextLook: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "aaaaaaaaaaaaaaaa",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    { at: "2026-12-01T10:00:00.000Z", sourceRef: `msg:whatsapp|old-${n}` },
  ],
  state: "open",
  steps: [],
  title: `Matter ${n}`,
  unknowns: [],
  ...o,
});

const item: MatterBatchItem = {
  at: "2026-12-03T11:00:00.000Z",
  channel: "whatsapp",
  people: ["person:ana-test"],
  sourceRef: "msg:whatsapp|new-1",
  text: "Did you send the form?",
  unitId: "unit_000000000009",
};

test("relevantMattersOf shows a call the matters its items cite, then those sharing a person and a word, never merely due ones", () => {
  const byRef = matterOf(1, {
    steps: [{ kind: "episode", ref: "unit_000000000009" }],
  });
  const byPerson = matterOf(2, {
    people: ["person:ana-test"],
    title: "Send the visa form",
  });
  const personOnly = matterOf(7, { people: ["person:ana-test"] });
  const due = matterOf(3, { nextLook: "2026-12-03T08:00:00.000Z" });
  const untouched = matterOf(4);
  const recentlyClosed = matterOf(5, {
    closedAt: "2026-11-20T10:00:00.000Z",
    goal: "The form went out",
    people: ["person:ana-test"],
    state: "done",
  });
  const longClosed = matterOf(6, {
    closedAt: new Date(NOW.getTime() - 40 * DAY).toISOString(),
    people: ["person:ana-test"],
    state: "dismissed",
  });
  const matters = relevantMattersOf(
    [item],
    [untouched, due, personOnly, byPerson, longClosed, recentlyClosed, byRef],
    NOW
  );
  expect(matters.map((m) => m.id)).toEqual([
    byRef.id,
    byPerson.id,
    recentlyClosed.id,
  ]);
});

test("relevantMattersOf keeps a matter he marked in reach long after it closed, so a similar item is judged by it", () => {
  const marked = matterOf(8, {
    closedAt: new Date(NOW.getTime() - 90 * DAY).toISOString(),
    feedback: "not_useful",
    people: ["person:ana-test"],
    state: "dismissed",
    title: "The form reminder",
  });
  const unmarked = { ...marked, feedback: null, id: "matter_000000000009" };
  // Another sender's matter about the form, marked: in reach by its words alone; by one shared word, not.
  const otherSender = matterOf(10, {
    ...marked,
    goal: "Send the form",
    id: "matter_000000000010",
    people: [],
  });
  const oneWord = matterOf(11, {
    ...marked,
    goal: "A reminder",
    id: "matter_000000000011",
    people: [],
    title: "The form",
  });
  expect(
    relevantMattersOf(
      [{ ...item, text: "Did you send the form?" }],
      [marked, unmarked, otherSender, oneWord],
      NOW
    ).map((m) => m.id)
  ).toEqual([otherSender.id, marked.id]);
});

test("relevantMattersOf keeps at most MAX_MATTERS_PER_CALL, those touched by ref first", () => {
  const many = Array.from({ length: MAX_MATTERS_PER_CALL + 5 }, (_, i) =>
    matterOf(i + 10, { people: ["person:ana-test"], title: "The form" })
  );
  const byRef = matterOf(1, {
    sources: [{ at: item.at, sourceRef: item.sourceRef }],
  });
  const matters = relevantMattersOf([item], [...many, byRef], NOW);
  expect(matters).toHaveLength(MAX_MATTERS_PER_CALL);
  expect(matters[0]?.id).toBe(byRef.id);
});

test("chunksOf cuts a batch by item count and by characters, keeping order", () => {
  const items = Array.from({ length: MAX_CHUNK_ITEMS + 1 }, (_, i) => ({
    ...item,
    sourceRef: `msg:whatsapp|n-${i}`,
  }));
  const byCount = chunksOf(items);
  expect(byCount.map((c) => c.length)).toEqual([MAX_CHUNK_ITEMS, 1]);
  expect(byCount.flat()).toEqual(items);

  const long = { ...item, text: "x".repeat(MAX_CHUNK_CHARS - 30) };
  expect(chunksOf([long, long, item]).map((c) => c.length)).toEqual([1, 2]);
});

test("a chunk's words leave room for the open index and the rules, never under 8,000 characters", () => {
  expect(chunkCharsOf([], [])).toBe(MAX_CHUNK_CHARS - 4);
  const open = Array.from({ length: 200 }, (_, i) => ({
    at: `2026-12-0${(i % 9) + 1}T00:00:00.000Z`,
    id: `am_${String(i).padStart(12, "0")}`,
    matterKey: "k".repeat(150),
    state: "open",
    title: "t".repeat(150),
  })) as unknown as Parameters<typeof chunkCharsOf>[0];
  expect(chunkCharsOf(open, [])).toBe(
    chunkCharsOf(open.slice(0, MAX_MATTERS_PER_CALL), [])
  );
  expect(chunkCharsOf(open, [])).toBeLessThan(MAX_CHUNK_CHARS);
  const big = {
    at: "",
    channel: "whatsapp",
    people: [],
    sourceRef: "r",
    text: "x".repeat(5000),
  };
  expect(chunksOf([big, big], 8000).map((c) => c.length)).toEqual([1, 1]);
});

test("held-matter-missed-on-arrival (#2298): an item citing a held matter skips the filter, and the open index lists it", () => {
  const held = matterOf(1, {
    sources: [{ at: item.at, sourceRef: item.sourceRef }],
    state: "ending_unconfirmed",
  });
  const done = matterOf(2, { ...held, id: matterOf(2).id, state: "done" });
  expect(shouldBypassFilter([item], [held])).toBe(true);
  expect(shouldBypassFilter([item], [done])).toBe(false);
  expect(openIndexOf([held, done]).map((x) => x.id)).toEqual([held.id]);
});

test("upsert-policy-hash-unchanged: an upsert with primary and a from_me wait chat keeps the exact policy hash", () => {
  const id = "matter_000000000042";
  const u = {
    people: ["person:ana-test"],
    primary: "msg:whatsapp|m-1",
    projects: [] as string[],
    sources: [
      {
        at: "2026-12-03T10:00:00.000Z",
        channel: "whatsapp",
        quote: "Will confirm shortly",
        sourceRef: "msg:whatsapp|m-1",
      },
    ],
    wait: {
      events: [{ chat: "Test Chat", from_me: true }],
      expects: "owner reply in Test Chat",
    },
  };
  const rules: OwnerInstruction[] = [
    {
      at: "2026-12-01T00:00:00.000Z",
      effect: "quiet",
      id: "inst_000000000001",
      said: "keep Test Chat quiet",
      schemaVersion: 1,
      scope: "channel:Test Chat",
      text: "Keep Test Chat quiet.",
    },
  ];
  const expectedSubject = {
    channels: ["whatsapp", "Test Chat"],
    matter: id,
    people: u.people,
    projects: u.projects,
  };
  expect(subjectOfMatter({ ...u, id })).toEqual(expectedSubject);
  expect(matterPolicyHash(subjectOfMatter({ ...u, id }), rules)).toBe(
    matterPolicyHash(expectedSubject, rules)
  );
  // Matches the stored Matter shape with the same sources and wait.
  const stored = matterOf(42, {
    people: u.people,
    projects: u.projects,
    sources: u.sources,
    wait: { ...u.wait, since: "2026-12-03T10:00:00.000Z" },
  });
  expect(matterPolicyHash(subjectOfMatter({ ...u, id }), rules)).toBe(
    matterPolicyHash(subjectOfMatter(stored), rules)
  );
});
