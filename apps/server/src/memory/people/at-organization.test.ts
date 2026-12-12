import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { Organization } from "../../records/organizations";
import { Person } from "../../records/people-file";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as contacts from "../../sources/contacts/contacts";
import type { Contact } from "../../sources/shared/normalize";
import { about, inputs } from "../../test-data/owner-requests-test-inputs";
import { said } from "../../test-data/record-fixtures";
import { readCorrections } from "../corrections/corrections";
import { answerRequestForOwner } from "../owner-requests/answer-owner-request";
import type { InboxRequestForOwner } from "../owner-requests/owner-request-model";
import { requestsForOwnerOf } from "../owner-requests/owner-request-model";
import { openingPartOf } from "../reads/opening-part";
import { CORRECTIONS } from "../store/memory-paths";
import {
  atOrganizationPairOf,
  atOrganizationPairsOf,
  atOrganizationRefOf,
} from "./at-organization";

// Made-up people: someone of his directory whose Contacts card names an organization of his directory (life#874).

const lou = Person.parse({ id: "lou", name: "Lou Martin" });
const garage = Organization.parse({
  aliases: ["The Garage"],
  id: "test-garage",
  name: "Test Garage",
});
const card = (company: string | null, work: string | null) =>
  ({
    company,
    handles: [],
    id: "card-lou",
    work,
  }) as unknown as Contact;
const pairsOf = (
  cards: Contact[],
  over: { corrections?: ReturnType<typeof said>[]; members?: string[] } = {}
) =>
  atOrganizationPairsOf(
    {
      canon: (r: string) => r,
      corrections: over.corrections ?? [],
      isOrganization: (r: string) => r === "person:test-garage",
      resolve: () => null,
      truth: {
        organizations: [
          {
            ...garage,
            people: (over.members ?? []).map((id) => ({ id, role: "x" })),
          },
        ],
        people: [lou],
      },
    } as never,
    (r) => (r === "person:lou" ? cards : [])
  );

test("a Contacts card naming an organization of his directory, by its name or an alias, with a job title: one pair, its role the title, its ref bound to both", () => {
  expect(
    pairsOf([card("The Garage", "Mechanic, Workshop, The Garage")])
  ).toEqual([
    {
      evidence: "Their Contacts card says “Mechanic, Workshop, The Garage”.",
      organization: "person:test-garage",
      person: "person:lou",
      role: "Mechanic, Workshop",
    },
  ]);
  expect(
    atOrganizationPairOf(
      atOrganizationRefOf({
        organization: "person:test-garage",
        person: "person:lou",
        role: "Mechanic",
      })
    )
  ).toEqual({ organization: "person:test-garage", person: "person:lou" });
});

test("never asked: no title, a company that is no organization of his, someone already there (or who left), a pair his No refused", () => {
  expect(pairsOf([card("Test Garage", "Test Garage")])).toEqual([]);
  expect(pairsOf([card("Other Garage", "Mechanic, Other Garage")])).toEqual([]);
  const mechanic = [card("Test Garage", "Mechanic, Test Garage")];
  expect(pairsOf(mechanic, { members: ["lou"] })).toEqual([]);
  const no = said({
    kind: "not-at-organization",
    organization: "person:test-garage",
    person: "person:lou",
  });
  expect(pairsOf(mechanic, { corrections: [no] })).toEqual([]);
});

test("the card: asked while the person matters, with the role it writes; one of his questions, never waiting on him now", () => {
  const pair = {
    evidence: "Their Contacts card says “Mechanic, Test Garage”.",
    organization: "person:test-garage",
    person: "person:dana",
    role: "Mechanic",
  };
  const asked = requestsForOwnerOf(
    inputs([about("person:dana")], { atOrganizations: [pair] })
  ).filter((x) => x.group === "at organization");
  expect(
    asked.map((x) => [
      x.ref,
      x.question,
      x.options.map((o) => o.id),
      openingPartOf(x),
    ])
  ).toEqual([
    [
      atOrganizationRefOf(pair),
      "Is Dana at person:test-garage as Mechanic?",
      ["yes", "not-at-organization"],
      "questions",
    ],
  ]);
  expect(asked[0]?.context).toBe(pair.evidence);
  expect(
    requestsForOwnerOf(
      inputs([about("person:x")], { atOrganizations: [pair] })
    ).filter((x) => x.group === "at organization")
  ).toEqual([]);
});

// The test data's owner (owner@example.com) and Test Bakery; his card says he is its owner.
const shown = (role: string) =>
  ({
    about: [],
    cardVersion: "0000000000000000",
    group: "at organization",
    kind: "person",
    ref: atOrganizationRefOf({
      organization: "person:test-bakery",
      person: "person:me",
      role,
    }),
  }) as unknown as InboxRequestForOwner;
const asked = shown("Owner");
beforeEach(() => {
  rmSync(CORRECTIONS, { force: true });
  spyOn(contacts, "readContactRecords").mockReturnValue([
    {
      ...card("Test Bakery", "Owner, Test Bakery"),
      handles: ["owner@example.com"],
      id: "card-me",
    },
  ]);
});
afterEach(() => rmSync(CORRECTIONS, { force: true }));

test("Yes adds the link through his directory's door, only on his own answer_request_for_owner; No is kept, so the pair is never asked again", async () => {
  await expect(
    answerRequestForOwner(
      asked,
      { cardVersion: asked.cardVersion, options: ["yes"] },
      "session"
    )
  ).rejects.toThrow("only through his own answer_request_for_owner");
  const added: string[][] = [];
  await answerRequestForOwner(
    asked,
    { cardVersion: asked.cardVersion, options: ["yes"] },
    "connector",
    {
      addOrganizationPerson: (...a) => {
        added.push(a);
        return Promise.resolve("Done");
      },
    }
  );
  expect(added).toEqual([["person:test-bakery", "person:me", "Owner"]]);
  await answerRequestForOwner(
    asked,
    { cardVersion: asked.cardVersion, options: ["not-at-organization"] },
    "session"
  );
  expect(
    readCorrections().map(({ at: _a, schemaVersion: _v, ...c }) => c)
  ).toEqual([
    {
      kind: "not-at-organization",
      organization: "person:test-bakery",
      person: "person:me",
    },
  ]);
  await expect(
    answerRequestForOwner(
      asked,
      { cardVersion: asked.cardVersion, options: ["not-at-organization"] },
      "session"
    )
  ).rejects.toThrow("no longer open");
});

test("a Yes on a role he did not see (the card changed since it was shown) is refused, writing nothing", async () => {
  const added: string[][] = [];
  const other = shown("Baker");
  await expect(
    answerRequestForOwner(
      other,
      { cardVersion: other.cardVersion, options: ["yes"] },
      "connector",
      {
        addOrganizationPerson: (...a) => {
          added.push(a);
          return Promise.resolve("Done");
        },
      }
    )
  ).rejects.toThrow("no longer open");
  expect(added).toEqual([]);
});
