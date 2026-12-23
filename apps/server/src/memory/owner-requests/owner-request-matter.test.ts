import { expect, test } from "bun:test";

import {
  inputs,
  line,
  request,
  stepsOf,
} from "../../test-data/owner-requests-test-inputs";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import type { RequestMatterSummary } from "./requests-for-owner";

const matterOf = (o: { id: string }, id: string, important?: true) => ({
  id,
  important,
  lifecycle: "open" as const,
  name: `Matter ${id.slice(-1)}`,
  owedTo: [],
  projects: [] as string[],
  status: "moving" as const,
  steps: stepsOf(o.id),
  waitingOn: [],
  with: [],
});

test("a card's matter carries his important mark, in `matter` and `onMatters`; an unmarked one has none on the wire", () => {
  const marked = line({ id: "obs_aaaaaaaaaaaa", text: "Send the quote." });
  const plain = line({ id: "obs_bbbbbbbbbbbb", text: "Call the bank." });
  const base = inputs([marked, plain], {
    requestsForOwner: [
      request("dec_00000000000a", "2026-11-25T09:00:00.000Z", marked.id),
      request("dec_00000000000b", "2026-11-25T09:00:00.000Z", plain.id),
    ],
    kept: new Set(),
    matters: [
      matterOf(marked, "matter_aaaaaaaaaaaa", true),
      matterOf(plain, "matter_bbbbbbbbbbbb"),
    ],
  });
  const byRef = new Map(requestsForOwnerOf(base).map((c) => [c.subject, c]));
  const card = byRef.get(marked.id);
  const shown: RequestMatterSummary = {
    id: "matter_aaaaaaaaaaaa",
    important: true,
    name: "Matter a",
  };
  expect(card?.matter).toEqual(shown);
  expect(card?.onMatters).toEqual([shown]);
  const other = byRef.get(plain.id);
  // On the wire (JSON) an unmarked matter has no `important` key at all.
  expect(JSON.parse(JSON.stringify(other?.matter))).toEqual({
    id: "matter_bbbbbbbbbbbb",
    name: "Matter b",
  });
});

test("a card's matter names its one other party, never one of several, a stranger or a guess", () => {
  const o = line({ id: "obs_aaaaaaaaaaaa", text: "Send the quote." });
  const onlyPartyWith = (
    over: Partial<
      Record<"owedTo" | "waitingOn" | "with", string[]> & {
        folds: Record<string, string>;
        inferred: string[];
      }
    >
  ) => {
    const { folds, inferred, ...people } = over;
    const card = requestsForOwnerOf(
      inputs([o], {
        folds,
        inferred,
        kept: new Set(),
        matters: [{ ...matterOf(o, "matter_aaaaaaaaaaaa"), ...people }],
        requestsForOwner: [
          request("dec_00000000000a", "2026-11-25T09:00:00.000Z", o.id),
        ],
      })
    ).find((c) => c.ref === "dec_00000000000a");
    // The matters it rides on stay as they were: a name each.
    expect(card?.onMatters[0]).not.toHaveProperty("onlyParty");
    return card?.matter?.onlyParty?.ref;
  };
  expect(onlyPartyWith({ with: ["person:dana"] })).toBe("person:dana");
  // The owner is never the other one, and one person under two refs is one.
  expect(
    onlyPartyWith({
      folds: { "person:dana-old": "person:dana" },
      owedTo: ["person:me", "person:dana-old"],
      with: ["person:dana"],
    })
  ).toBe("person:dana");
  expect(
    onlyPartyWith({ waitingOn: ["person:noor"], with: ["person:dana"] })
  ).toBeUndefined();
  expect(
    onlyPartyWith({ with: ["person:dana", "unknown:Camille"] })
  ).toBeUndefined();
  expect(onlyPartyWith({ with: ["unknown:Camille"] })).toBeUndefined();
  const guess = "inf_000000000001";
  expect(
    onlyPartyWith({ inferred: [guess], with: [`person:${guess}`] })
  ).toBeUndefined();
  expect(onlyPartyWith({ with: ["person:me"] })).toBeUndefined();
  expect(onlyPartyWith({})).toBeUndefined();
});
