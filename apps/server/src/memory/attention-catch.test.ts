import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catchUpOnRule } from "./attention-catch";
import type { Built } from "./units";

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
      ],
    },
    people,
    {
      file: join(dir, "attention-matters.jsonl"),
      filterAsk: (input) => {
        screened.push(
          (input as { items: { text: string }[] }).items.map((i) => i.text)
        );
        return Promise.resolve({ review: false });
      },
      now: new Date("2026-12-04T10:00:00.000Z"),
    }
  );
  expect(res).toEqual({ applied: 0, items: 3 });
  expect(screened).toHaveLength(1);
  const [reply, first, second] = screened[0] ?? [];
  expect(reply).toContain("Ok");
  expect(first).toContain("plumber");
  expect(second).toContain("boiler");
});
