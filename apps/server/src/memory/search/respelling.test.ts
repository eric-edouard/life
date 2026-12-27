import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { withMemoryStore } from "../index/memory-store";
import { readRespellings, respellingsOf, spelledAs } from "./respelling";

const dir = mkdtempSync(join(tmpdir(), "respelling-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const path = join(dir, "index.sqlite");

withMemoryStore((db) => {
  const add = db.query(
    "insert into search (id, text, quote) values (?, ?, '')"
  );
  const unit = db.query(
    "insert into unit_search (id, title, summary, topics) values (?, ?, '', '')"
  );
  for (let i = 0; i < 4; i += 1) {
    add.run(`obs_${i}`, "The château lease with Marcel, a question of 北京");
    unit.run(`unit_${i}`, "Apartment renovation in March");
  }
  add.run("obs_rare", "leese");
}, path);

const readRespelling = (query: string, isShown = (_: string) => true) =>
  spelledAs(readRespellings(query, path), (w) => Promise.resolve(isShown(w)));

test("a word his memory never holds is spelled as the closest one it does", async () => {
  expect(await readRespelling("leese")).toBe("lease");
  expect(await readRespelling("Laese")).toBe("lease");
  expect(await readRespelling("lase")).toBe("lease");
  expect(await readRespelling("leasse")).toBe("lease");
  expect(await readRespelling("Chatau leese")).toBe("chateau lease");
  // Two letters off a long word, and one still being typed.
  expect(await readRespelling("appartmant")).toBe("apartment");
  expect(await readRespelling("rennova")).toBe("renova");
});

test("a word it holds, or starts to, stays as typed: never its neighbours'", async () => {
  for (const words of ["lease", "leas", "march", "chât", "??", "", "北京市"]) {
    expect(await readRespelling(words)).toBeUndefined();
  }
  // Too short to guess, a number, or near nothing.
  for (const words of ["les", "2031", "zanzibar"]) {
    expect(await readRespelling(words)).toBeUndefined();
  }
});

test("the closest wins, a whole word before the start of a longer one, then the most used", () => {
  const held = [
    { term: "johns", texts: 50 },
    { term: "john", texts: 9 },
    { term: "joni", texts: 5 },
  ];
  expect(respellingsOf("jonh", held)[0]).toBe("john");
  expect(respellingsOf("piano", held)).toEqual([]);
});

test("a spelling only what he hid or deleted holds is never used: the next one he may see is", async () => {
  expect(await readRespelling("leese", () => false)).toBeUndefined();
  const words = [{ closest: ["leesa", "lease"], word: "leese" }];
  const isShown = (w: string) => Promise.resolve(w === "lease");
  expect(await spelledAs(words, isShown)).toBe("lease");
});
