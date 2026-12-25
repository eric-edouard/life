import { expect, test } from "bun:test";

import { parseSourcedRef, SOURCE_NAMES, SourceName } from "./source-name";

test("SourceName and parseSourcedRef accept built-in and plugin ids and reject invalid ids", () => {
  for (const name of SOURCE_NAMES) {
    expect(SourceName.parse(name)).toBe(name);
  }
  expect(SourceName.parse("acme-notes")).toBe("acme-notes");
  expect(parseSourcedRef("msg:acme-notes|note-1")).toEqual({
    id: "msg:acme-notes|note-1",
    kind: "message",
    message: "note-1",
    source: "acme-notes",
  });
  expect(SourceName.safeParse("../bad").success).toBe(false);
  expect(SourceName.safeParse("UPPER").success).toBe(false);
  expect("error" in parseSourcedRef("msg:../bad|note-1")).toBe(true);
  expect("error" in parseSourcedRef("msg:UPPER|note-1")).toBe(true);
});
