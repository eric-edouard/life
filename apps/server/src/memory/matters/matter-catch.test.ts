import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Matter, MatterUpsert } from "../../records/matter-version";
import { seedMatters } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../deletions";
import type { Truth } from "../read-truth";
import type { Built } from "../units";
import { catchUpOnRule } from "./matter-catch";
import { recordMatterControl } from "./matter-controls";
import { readMatterLog } from "./matter-events";
import { applyUpsert } from "./matter-state";
import { readMattersNow } from "./matter-store";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const unitOf = (
  id: string,
  person: string,
  at: string,
  text: string
): Built => ({
  messages: [{ at, fromMe: false, id, sender: person, text }],
  text,
  unit: {
    date: at.slice(0, 10),
    end: at,
    hash: "0000000000000000",
    id: `unit_${id.padStart(12, "0")}`,
    key: `chat-${id}`,
    people: [person],
    refs: [],
    schemaVersion: 1,
    source: "whatsapp",
    start: at,
    stats: { chars: text.length, fromMe: 0, items: 1 },
    title: "Chat",
  },
});

const people = {
  nameOf: (ref: string) => ref,
  refOf: (ref: string) => ref,
  resolve: (s: string) => s,
  truth: {} as Truth,
};

/** A recorded conversation-day with p-one; `fromMe` when he spoke in it. */
const voiceOf = (id: string, fromMe: number): Built => {
  const b = unitOf(id, "person:p-one", "2026-12-03T09:00:00.000Z", "");
  return {
    ...b,
    unit: {
      ...b.unit,
      key: `conv-${id}`,
      source: "voice",
      stats: { ...b.unit.stats, fromMe },
    },
  };
};

test("a catch rule screens again the days already seen, in its scope only, newest first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-attn-catch-"));
  dirs.push(dir);
  const screened: string[][] = [];
  const res = await catchUpOnRule(
    { scope: "person:p-one" },
    {
      built: [
        unitOf(
          "1",
          "person:p-one",
          "2026-11-22T10:00:00.000Z",
          "The boiler quote is 900."
        ),
        unitOf("2", "person:p-two", "2026-11-30T10:00:00.000Z", "Lunch?"),
        // A note in scope never arrives: never screened.
        {
          ...unitOf(
            "4",
            "person:p-one",
            "2026-12-02T10:00:00.000Z",
            "Note: call the plumber."
          ),
          unit: {
            ...unitOf("4", "person:p-one", "2026-12-02T10:00:00.000Z", "x")
              .unit,
            source: "notes",
          },
        },
        // He replied after it: the arrival's gate would drop the line; a catch reads it.
        {
          ...unitOf(
            "3",
            "person:p-one",
            "2026-12-01T10:00:00.000Z",
            "The plumber comes Friday."
          ),
          messages: [
            {
              at: "2026-12-01T10:00:00.000Z",
              fromMe: false,
              id: "3",
              sender: "person:p-one",
              text: "The plumber comes Friday.",
            },
            {
              at: "2026-12-01T10:05:00.000Z",
              fromMe: true,
              id: "3b",
              sender: "owner",
              text: "Ok",
            },
          ],
        },
        voiceOf("5", 1),
        // A conversation he never spoke in (the TV, the next table): never screened, as on arrival.
        voiceOf("6", 0),
      ],
    },
    people,
    {
      file: join(dir, "matter-log.jsonl"),
      filterAsk: (input) => {
        screened.push(
          (input as { items: { text: string }[] }).items.map((i) => i.text)
        );
        return Promise.resolve({ review: false });
      },
      now: new Date("2026-12-04T10:00:00.000Z"),
      spoken: (units) =>
        Promise.resolve(
          new Map(
            units.map((u) => [
              u.id,
              [
                {
                  at: "2026-12-03T09:00:00.000Z",
                  ref: `job-${u.key}:0@2026-12-03T09:00:00.000Z`,
                  speaker: "person:p-one",
                  text: "Bring the boiler receipt.",
                },
              ],
            ])
          )
        ),
    }
  );
  expect(res).toEqual({ applied: 0, cut: 0, items: 4, unseen: 0 });
  expect(screened).toHaveLength(1);
  const [spoken, reply, first, second] = screened[0] ?? [];
  expect(spoken).toContain("receipt");
  expect(reply).toContain("Ok");
  expect(first).toContain("plumber");
  expect(second).toContain("boiler");
});

test("a chunk whose write went stale (his Dismiss during the call) is screened again at once, writing only what was dropped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-attn-catch-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  const now = new Date("2026-12-04T10:00:00.000Z");
  const text = "The boiler quote is 900.";
  const upsertOf = (matterKey: string, id?: string) => ({
    delivery: "offer",
    evidence: "strong",
    goal: `Handle ${matterKey}`,
    ...(id ? { id } : {}),
    impact: "medium",
    matterKey,
    nextStep: { kind: "do", text: `Settle ${matterKey}` },
    sources: [
      {
        at: "2026-11-30T10:00:00.000Z",
        channel: "whatsapp",
        quote: text,
        sourceRef: "msg:whatsapp|7",
      },
    ],
    steps: [{ kind: "to_do", ref: "msg:whatsapp|7" }],
    title: matterKey,
  });
  const made = applyUpsert(undefined, MatterUpsert.parse(upsertOf("old")), {
    at: "2026-11-30T11:00:00.000Z",
    policyHash: "0000000000000000",
  });
  if (!made.ok) {
    throw new Error("expected ok");
  }
  const [old] = seedMatters([made.matter], file) as [Matter];
  let observed = 0;
  const res = await catchUpOnRule(
    { scope: "person:p-one" },
    { built: [unitOf("7", "person:p-one", "2026-11-30T10:00:00.000Z", text)] },
    people,
    {
      file,
      filterAsk: async () => ({ review: true }),
      now,
      observerAsk: () => {
        observed += 1;
        if (observed === 1) {
          recordMatterControl(old.id, { kind: "dismiss" }, { file, now });
        }
        const created = readMattersNow(NO_DELETIONS, undefined, file).find(
          (m) => m.matterKey === "new"
        );
        return Promise.resolve({
          upserts: [upsertOf("new", created?.id), upsertOf("old", old.id)],
        });
      },
      readers: {
        appointments: async () => ({
          fresh: {},
          request: { kind: "appointments" },
          status: "unavailable",
        }),
        openSteps: async () => new Map(),
        payments: async (req) => ({
          fresh: {},
          request: req,
          status: "unavailable",
        }),
        projects: async () => [],
        search: async (req) => ({
          fresh: {},
          request: req,
          status: "unavailable",
        }),
        source: async () => undefined,
        unit: async (req) => ({
          fresh: {},
          request: req,
          status: "unavailable",
        }),
      },
    }
  );
  expect(observed).toBe(2);
  expect(res).toMatchObject({ applied: 1, unseen: 0 });
  const live = readMattersNow(NO_DELETIONS, undefined, file);
  expect(live.find((m) => m.id === old.id)?.state).toBe("dismissed");
  // The new matter was written once: the re-screen opened nothing again.
  const added = live.find((m) => m.matterKey === "new");
  expect(
    readMatterLog(file).filter(
      (e) => e.kind === "opened" && e.matterId === added?.id
    )
  ).toHaveLength(1);
});
