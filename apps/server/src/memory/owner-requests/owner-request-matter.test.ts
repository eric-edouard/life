import { expect, test } from "bun:test";

import {
  inputs,
  line,
  request,
  stepsOf,
} from "../../test-data/owner-requests-test-inputs";
import { matterNowFixture } from "../../test-data/test-matters";
import { matterBookOf } from "../matters/matters";
import type { RequestInputs } from "../needs-owner/owner-request-context";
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
  const onlyPartyWith = (
    over: Partial<
      Record<"owedTo" | "waitingOn" | "with", string[]> & {
        folds: Record<string, string>;
        inferred: string[];
        /** What the matter's one step is made from. */
        said: { speaker?: string; subjects?: string[] };
        steps: RequestInputs["matters"][number]["steps"];
      }
    >
  ) => {
    const { folds, inferred, said, ...people } = over;
    const o = line({
      id: "obs_aaaaaaaaaaaa",
      speaker: "person:me",
      text: "Send the quote.",
      ...said,
    });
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
  // A step's role keeps its first person: everyone its observation names counts, known or not.
  const withDana = { with: ["person:dana"] };
  expect(
    onlyPartyWith({
      ...withDana,
      said: { subjects: ["person:dana", "project:boat"] },
    })
  ).toBe("person:dana");
  expect(
    onlyPartyWith({
      ...withDana,
      said: { subjects: ["person:dana", "person:noor"] },
    })
  ).toBeUndefined();
  expect(
    onlyPartyWith({
      ...withDana,
      said: { speaker: "person:dana", subjects: ["unknown:Camille"] },
    })
  ).toBeUndefined();
  // An episode keeps only its first person here: who else took part can't be told.
  const [step] = stepsOf("ep_aaaaaaaaaaaa");
  expect(
    onlyPartyWith({
      ...withDana,
      steps: step
        ? [...stepsOf("obs_aaaaaaaaaaaa"), { ...step, kind: "episode" }]
        : [],
    })
  ).toBeUndefined();
  expect(onlyPartyWith({})).toBeUndefined();
});

test("a matter made from messages names its one other party by who wrote them, a stranger counting and the owner not", () => {
  const onlyPartyFrom = (
    senders: readonly (string | undefined)[],
    people: string[],
    isClosing = false
  ) => {
    const sources = senders.map((by, i) => ({
      at: `2026-12-01T09:0${i}:00.000Z`,
      ...(by === undefined ? {} : { by }),
      quote: "Can you send the quote?",
      ref: `msg:whatsapp|m${i}`,
    }));
    const [primary] = sources;
    const matters = matterBookOf(
      [
        matterNowFixture({
          ...(isClosing
            ? {
                closingRefs: [
                  { at: "2026-12-02T09:00:00.000Z", ref: "msg:whatsapp|end" },
                ],
              }
            : {}),
          goal: "The quote is sent",
          id: "matter_aaaaaaaaaaaa",
          people,
          primary,
          sources,
          steps: sources.map(({ ref }) => ({ kind: "to_do", ref })),
          title: "Quote",
        }),
      ],
      {
        episodeOf: new Map(),
        isMailer: () => false,
        ledger: [],
        observations: [],
        refOf: (r) => r,
        retired: new Map(),
        todoItems: [],
      },
      "2026-12-02"
    );
    expect(matters[0]?.openSteps).toHaveLength(isClosing ? 0 : senders.length);
    const card = requestsForOwnerOf(
      inputs([], {
        // A sender is kept as written, and read as who it is today.
        folds: { "unknown:+33600000001": "person:dana" },
        matters,
        requestsForOwner: [
          request(
            "dec_00000000000a",
            "2026-12-25T09:00:00.000Z",
            "msg:whatsapp|m0"
          ),
        ],
      })
    ).find((c) => c.ref === "dec_00000000000a");
    expect(card?.matter?.id).toBe("matter_aaaaaaaaaaaa");
    return card?.matter?.onlyParty?.ref;
  };
  const dana = "unknown:+33600000001";
  expect(onlyPartyFrom([dana], ["person:dana"])).toBe("person:dana");
  expect(
    onlyPartyFrom([dana], ["person:dana", "person:noor"])
  ).toBeUndefined();
  // A stranger is never among a matter's people: only who wrote says so.
  expect(
    onlyPartyFrom([dana, "unknown:Camille"], ["person:dana"])
  ).toBeUndefined();
  // A closing matter has no open step left: who wrote its ended ones still counts.
  expect(
    onlyPartyFrom(["unknown:Camille"], ["person:dana"], true)
  ).toBeUndefined();
  expect(onlyPartyFrom([dana], ["person:dana"], true)).toBe("person:dana");
  // The owner's own message to Dana.
  expect(onlyPartyFrom(["person:me"], ["person:dana"])).toBe("person:dana");
  // No sender kept: who else was there can't be told.
  expect(onlyPartyFrom([undefined], ["person:dana"])).toBeUndefined();
});
