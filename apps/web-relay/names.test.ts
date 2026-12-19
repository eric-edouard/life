import { expect, test } from "bun:test";

import {
  blockedReasonOf,
  isNameShape,
  nameOfHost,
  nearNamesOf,
  randomName,
} from "./names";

const RANDOM_NAME = /^[a-z2-7]{10}$/;

test("relay-name-shape: a name's shape: 3 to 30 of a-z, 0-9 and hyphen, no hyphen at an end, no double hyphen", () => {
  for (const good of ["sam", "sam-notes", "a1b", "x".repeat(30)]) {
    expect(isNameShape(good)).toBe(true);
  }
  for (const bad of [
    "ab",
    "-x",
    "x-",
    "Sam",
    "s_m",
    "xn--abc",
    "a--b",
    "x".repeat(31),
    "sam.notes",
  ]) {
    expect(isNameShape(bad)).toBe(false);
  }
});

test("relay-name-blocked: sign-in look-alikes, other companies and the relay's own names are blocked, with their reason", () => {
  expect(blockedReasonOf("sam-login")).toBe("sign-in");
  expect(blockedReasonOf("mybank")).toBe("sign-in");
  expect(blockedReasonOf("claude-home")).toBe("company");
  expect(blockedReasonOf("relay")).toBe("reserved");
  expect(blockedReasonOf("sam-notes")).toBeNull();
});

test("random names are 10 base32 characters and well shaped", () => {
  const name = randomName();
  expect(name).toMatch(RANDOM_NAME);
  expect(isNameShape(name)).toBe(true);
});

test("near names are well shaped and allowed", () => {
  const near = nearNamesOf("sam");
  expect(near.length).toBeGreaterThan(2);
  expect(near.every((n) => isNameShape(n) && !blockedReasonOf(n))).toBe(true);
  expect(nearNamesOf("x".repeat(30)).every(isNameShape)).toBe(true);
});

test("relay-host-one-label: a host is a name only one label under the domain", () => {
  expect(nameOfHost("sam.hostedbyme.app")).toBe("sam");
  expect(nameOfHost("a.sam.hostedbyme.app")).toBeNull();
  expect(nameOfHost("life.example.com")).toBeNull();
  expect(nameOfHost("hostedbyme.app")).toBeNull();
});
