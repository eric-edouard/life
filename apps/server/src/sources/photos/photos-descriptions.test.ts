import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import {
  readDescriptions,
  readHandled,
  readIdentityMatches,
  readUuidsMissingIdentity,
  updateDescriptionIdentities,
  writeDescriptions,
} from "./photos-descriptions";

const store = () =>
  join(mkdtempSync(join(tmpdir(), "descriptions-")), "store.sqlite");
const row = (uuid: string, over = {}) => ({
  model: "made-up",
  outcome: "described" as const,
  text: "A beach at dusk.",
  uuid,
  ...over,
});

test("a store not made yet reads as empty", () => {
  const path = store();
  expect(readDescriptions(["A"], path).size).toBe(0);
  expect(readHandled(path).size).toBe(0);
});

test("a described photo is never written over; a failed one or one with no image is, by the next try", () => {
  const path = store();
  writeDescriptions(
    [
      row("A"),
      row("B", { error: "timed out", outcome: "failed", text: undefined }),
      row("C", { outcome: "no-image", text: undefined }),
    ],
    path
  );
  writeDescriptions(
    [
      row("A", { text: "Another reading." }),
      row("B"),
      row("C", { text: "A tree." }),
    ],
    path
  );
  expect(readDescriptions(["A", "B", "C", "D"], path)).toEqual(
    new Map([
      ["A", "A beach at dusk."],
      ["B", "A beach at dusk."],
      ["C", "A tree."],
    ])
  );
});

test("a photo is settled when described, failed less than a day ago, or without an image less than a week ago", () => {
  const path = store();
  writeDescriptions(
    [
      row("done"),
      row("fresh", { outcome: "failed", text: undefined }),
      row("old", { outcome: "failed", text: undefined }),
      row("none", { outcome: "no-image", text: undefined }),
      row("none-old", { outcome: "no-image", text: undefined }),
    ],
    path
  );
  const db = new Database(path);
  db.run(
    "update descriptions set at = '2020-01-01T00:00:00.000Z' where uuid in ('old', 'none-old')"
  );
  db.run(
    `update descriptions set at = '${new Date(clock().getTime() - 3 * DAY).toISOString()}' where uuid in ('none')`
  );
  db.close();
  expect(readHandled(path)).toEqual(new Set(["done", "fresh", "none"]));
});

// bump-keeps-stored-replies: a photo described under an older version still shows and is not described again.
test("case bump-keeps-stored-replies: rows of any version of the prompt are read and settled; another prompt's are not", () => {
  const path = store();
  writeDescriptions([row("A"), row("B")], path);
  const db = new Database(path);
  db.run(
    "update descriptions set prompt = 'photo-description.v0' where uuid = 'A'"
  );
  db.run(
    "update descriptions set prompt = 'other-description.v1' where uuid = 'B'"
  );
  db.close();
  expect([...readDescriptions(["A", "B"], path).keys()]).toEqual(["A"]);
  expect([...readHandled(path)]).toEqual(["A"]);
});

test("identity columns upgrade legacy 7-column stores in place and match exact prompt only", () => {
  const path = store();
  const legacy = new Database(path);
  legacy.run(`create table descriptions (
    uuid text not null, prompt text not null, outcome text not null, text text, error text, model text not null, at text not null,
    primary key (uuid, prompt)) without rowid`);
  legacy.run(
    "insert into descriptions values ('L1', 'photo-description.v2', 'described', 'Sunset.', null, 'm', '2026-10-10T10:00:00.000Z')"
  );
  legacy.run(
    "insert into descriptions values ('L2', 'photo-description.v1', 'described', 'Old prompt.', null, 'm', '2026-10-10T10:00:00.000Z')"
  );
  legacy.close();

  expect(readUuidsMissingIdentity(path).toSorted()).toEqual(["L1", "L2"]);
  expect(
    updateDescriptionIdentities(
      [
        { cloudGuid: "G1", fingerprint: "FP1", uuid: "L1" },
        { cloudGuid: "G2", fingerprint: "FP2", uuid: "L2" },
      ],
      path
    )
  ).toBe(2);
  expect(readUuidsMissingIdentity(path)).toEqual([]);

  const v2Matches = readIdentityMatches(path, "photo-description.v2");
  expect([...v2Matches.byCloudGuid.keys()]).toEqual(["G1"]);
  expect([...v2Matches.byFingerprint.keys()]).toEqual(["FP1"]);
  expect(
    readDescriptions(
      ["NEW-1", "NEW-2"],
      path,
      new Map([
        ["NEW-1", { cloudGuid: "G1" }],
        ["NEW-2", { cloudGuid: "G2" }],
      ]),
      "photo-description.v2"
    )
  ).toEqual(new Map([["NEW-1", "Sunset."]]));
});
