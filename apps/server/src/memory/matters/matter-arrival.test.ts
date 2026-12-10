import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Built } from "../units";
import { runMatterArrival } from "./matter-arrival";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-matter-arrival-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const PEOPLE_NAMES: Record<string, string> = {
  "person:p-one": "P One",
  "person:p-two": "P Two",
};
const people = {
  nameOf: (ref: string) => PEOPLE_NAMES[ref] ?? ref,
  refOf: (ref: string) => ref,
  resolve: (s: string) => s,
};

const sampleBuilt = (): Built => ({
  messages: [
    {
      at: "2026-12-02T10:00:00.000Z",
      fromMe: false,
      id: "m1",
      sender: "person:p-one",
      text: "Can you meet Thursday at 3pm?",
    },
  ],
  text: "Can you meet Thursday at 3pm?",
  unit: {
    date: "2026-12-02",
    end: "2026-12-02T10:00:00.000Z",
    hash: "0000000000000000",
    id: "unit_111111111111",
    key: "chat-1",
    people: ["person:p-one"],
    refs: [],
    schemaVersion: 1,
    source: "whatsapp",
    start: "2026-12-02T10:00:00.000Z",
    stats: { chars: 30, fromMe: 0, items: 1 },
    title: "Chat with P One",
  },
});

describe("runMatterArrival (appointment shell)", () => {
  test("a rules change does not re-read appointments already seen under other rules", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const read: number[] = [];
    const run = () =>
      runMatterArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve({ failed: [], stored: ready.length });
          },
          now: new Date("2026-12-02T10:20:00.000Z"),
          online: async () => true,
          seenPath,
        }
      );
    expect((await run()).appointmentReads).toBe(1);
    const seen = JSON.parse(readFileSync(seenPath, "utf8")) as Record<
      string,
      string
    >;
    writeFileSync(
      seenPath,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(seen).map(([k, v]) => [
            k,
            `${v.split(" ")[0]} ffffffffffffffff`,
          ])
        )
      )
    );
    const again = await run();
    expect(again.items).toBe(1);
    expect(again.appointmentReads).toBe(0);
    expect(read).toEqual([1]);
  });

  test("case appointment-failed-not-stamped: a failed appointment read is read again on the next pass", async () => {
    const dir = tempDir();
    const read: number[] = [];
    const run = () =>
      runMatterArrival(
        { built: [sampleBuilt()], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: (ready) => {
            read.push(ready.length);
            return Promise.resolve(
              read.length === 1
                ? { failed: ready, stored: 0 }
                : { failed: [], stored: ready.length }
            );
          },
          now: new Date("2026-12-02T10:20:00.000Z"),
          online: async () => true,
          seenPath: join(dir, "matter-seen.json"),
        }
      );
    expect((await run()).appointmentReads).toBe(0);
    expect((await run()).appointmentReads).toBe(1);
    expect((await run()).appointmentReads).toBe(0);
    expect(read).toEqual([1, 1]);
  });

  // night-never-screened-held: the night reads what the day's gate held.
  test("night-never-screened-held: a group message he never wrote in, held all day, is collected by the night's pass", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const group = sampleBuilt();
    group.unit = {
      ...group.unit,
      key: "120363000000000001@g.us",
      people: ["person:p-one", "person:p-two"],
      title: "Climbing",
    };
    group.messages = [
      ...group.messages,
      {
        at: "2026-12-02T10:01:00.000Z",
        fromMe: false,
        id: "m2",
        sender: "person:p-two",
        text: "Who brings the rope on Sunday?",
      },
    ];
    const run = (night: boolean) =>
      runMatterArrival(
        { built: [group], fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          night,
          now: new Date("2026-12-03T05:00:00.000Z"),
          online: async () => true,
          seenPath,
        }
      );
    expect((await run(false)).items).toBe(0);
    expect((await run(true)).items).toBe(2);
  });
});
