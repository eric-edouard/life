import { expect, test } from "bun:test";
import invoice from "../../../../../scripts/matter-fixtures/paid-invoice-closes.json";
import { Matter } from "../../records/matter-version";
import {
  CANDIDATE_LIMIT,
  readMatterCandidates,
  touchOf,
} from "./matter-candidates";
import { shouldBypassFilter } from "./matter-filter";

const open = Matter.parse(invoice.initialMatters[0]);
const item = {
  at: open.at,
  channel: "gmail",
  people: ["person:ash"],
  sourceRef: "msg:gmail|receipt",
  text: "Power Co received payment for invoice 42",
};

test("paid-invoice-closes: receipt naming the invoice bypasses the model filter", () => {
  expect(shouldBypassFilter([item], [open])).toBe(true);
  expect(
    shouldBypassFilter(
      [{ ...item, text: "Power Co received payment for invoice 43" }],
      [open]
    )
  ).toBe(false);
});

test("candidate lookup ranks raw identity, then shared person, then meaning even outside the newest 200", async () => {
  const others = Array.from({ length: 201 }, (_, i) => ({
    ...open,
    goal: "Another job",
    id: String(i),
    matterKey: "other",
    title: "Other",
  }));
  const identity = { ...open, id: "identity", primarySource: item.sourceRef };
  const person = {
    ...open,
    id: "person",
    matterKey: "other-request",
    people: item.people,
  };
  const meaning = {
    ...open,
    id: "meaning",
    matterKey: "utilities",
    title: "Utility bill",
  };
  const embedder = {
    embed: async (texts: string[], as: string) =>
      texts.map((t) =>
        as === "query" || t.includes("Utility bill") ? [1, 0] : [0, 1]
      ),
    model: "local",
  };
  const candidates = await readMatterCandidates(
    [item],
    [...others, meaning, person, identity],
    embedder
  );
  expect(candidates).toHaveLength(CANDIDATE_LIMIT);
  expect(candidates.slice(0, 3).map((m) => m.id)).toEqual([
    "identity",
    "person",
    "meaning",
  ]);
  const offline = await readMatterCandidates(
    [item],
    [...others, meaning],
    null
  );
  expect(offline[0]?.id).toBe("meaning");
});

test("matter-people-refof-index: a batch's people are read one by one, never with map's index as where a handle was read", () => {
  // The live refOf takes where a handle was read (`from`) second: an index there crashed matter.arrival.
  const refOf = (ref: string, ...rest: unknown[]) => {
    expect(rest).toEqual([]);
    return ref;
  };
  const people = ["unknown:Ana", "person:ash"];
  const touch = touchOf(
    [{ ...item, people, sourceRef: "msg:x", text: "See you soon" }],
    refOf
  );
  expect(touch({ ...open, people: ["person:ash"] })).toBe("person");
});
