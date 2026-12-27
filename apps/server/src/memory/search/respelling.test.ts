import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { withMemoryStore } from "../index/memory-store";
import { readRespelling, respelled } from "./respelling";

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

test("a word his memory never holds is spelled as the closest one it does", () => {
  expect(readRespelling("leese", path)).toBe("lease");
  expect(readRespelling("Laese", path)).toBe("lease");
  expect(readRespelling("lase", path)).toBe("lease");
  expect(readRespelling("leasse", path)).toBe("lease");
  expect(readRespelling("Chatau leese", path)).toBe("chateau lease");
  // Two letters off a long word, and one still being typed.
  expect(readRespelling("appartmant", path)).toBe("apartment");
  expect(readRespelling("rennova", path)).toBe("renova");
});

test("a word it holds, or starts to, stays as typed: never its neighbours'", () => {
  for (const words of ["lease", "leas", "march", "chât", "??", "", "北京市"]) {
    expect(readRespelling(words, path)).toBeUndefined();
  }
  // Too short to guess, a number, or near nothing.
  for (const words of ["les", "2031", "zanzibar"]) {
    expect(readRespelling(words, path)).toBeUndefined();
  }
});

test("the closest wins, a whole word before the start of a longer one, then the most used", () => {
  const held = [
    { term: "johns", texts: 50 },
    { term: "john", texts: 9 },
    { term: "joni", texts: 5 },
  ];
  expect(respelled("jonh", held)).toBe("john");
  expect(respelled("piano", held)).toBeUndefined();
});
