import { expect, test } from "bun:test";

import type { Closeness } from "../../records/closeness-line";
import type { Correction } from "../../records/correction";
import { readPeople } from "../people/read-people";
import { latestInUseOf, organizationTestOf } from "./ref-kinds";

const service = (person: string): readonly [string, Closeness] => [
  person,
  {
    at: "2026-10-01T00:00:00.000Z",
    counts: "0",
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
    person,
    personal: "acquaintance",
    schemaVersion: 1,
    service: true,
    why: "service",
    work: "acquaintance",
  },
];

test("an organization is his directory's, else its latest inferred record's flag, else a service in closeness unless his closeness word covers it", () => {
  let reads = 0;
  const corrections: Correction[] = [
    {
      at: "2026-10-01T00:00:00.000Z",
      kind: "closeness",
      person: "person:inf_cafe",
      personal: "regular",
      schemaVersion: 1,
    },
  ];
  const isOrganization = organizationTestOf(
    [{ id: "test-bakery" }],
    latestInUseOf([
      { confidence: 0.9, id: "inf_shop", isOrganization: true },
      { confidence: 0.6, id: "inf_kit", isOrganization: true },
      // Its latest record in use decides: a person after all.
      { confidence: 0.6, id: "inf_kit", isOrganization: false },
    ]),
    { canon: (r) => r, corrections },
    () => {
      reads += 1;
      return new Map([service("person:inf_bank"), service("person:inf_cafe")]);
    }
  );
  // The directory and the inferred flag decide without reading closeness.
  expect(isOrganization("person:test-bakery")).toBe(true);
  expect(isOrganization("person:inf_shop")).toBe(true);
  expect(reads).toBe(0);
  expect(isOrganization("person:inf_kit")).toBe(false);
  expect(isOrganization("person:inf_bank")).toBe(true);
  expect(isOrganization("person:inf_cafe")).toBe(false);
  expect(isOrganization("person:test-ana")).toBe(false);
  expect(reads).toBe(1);
});

test("his directory's organization reads by its name, an alias and its own address, is someone he knows and an organization; another address at its domain is not it", async () => {
  const people = await readPeople();
  for (const s of ["Test Bakery", "The Bakery", "hello@bakery.example"]) {
    expect(people.resolve(s)).toBe("person:test-bakery");
  }
  expect(people.resolve("ana@bakery.example")).toBeNull();
  expect(people.isOrganization("person:test-bakery")).toBe(true);
  expect(people.isOrganization("person:test-ana")).toBe(false);
  expect(people.isKnownToHim("person:test-bakery")).toBe(true);
  expect(people.nameOf("person:test-bakery")).toBe("Test Bakery");
  expect(people.relationOf("person:test-bakery")).toBe("where Test Ana works");
});

test("who wrote a message is someone he knows only once placed: never a sender Life can't name", async () => {
  const { isKnownWriter } = await readPeople();
  expect(isKnownWriter("unknown:hello@bakery.example")).toBe(true);
  expect(isKnownWriter("unknown:ana@bakery.example")).toBe(false);
  expect(isKnownWriter("agent:builder")).toBe(false);
});
