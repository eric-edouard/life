import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { ARCHIVE, archiveDb } from "../../../sources/archive/archived";
import { keepScreenWords } from "../../../sources/screen/screen-words";
import { buildServer } from "../mcp";
import { capabilitiesAtConnector } from "../mcp-tool";
import { MEMORY_READ_TOOLS } from "./memory-read-tools";

// Who `search` and `fetch` tell of the words on his screen: his own apps and his main session. A registered agent, which
// an event can wake, and a paired agent are told of none: they are never a background model's input.

const store = () => {
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${archiveDb("screen")}${end}`, { force: true });
  }
};
beforeAll(() => {
  store();
  keepScreenWords(
    {
      app: "com.example.reader",
      appName: "Reader",
      lines: ["The Marbeck lease ends in June"],
      title: "Quay",
    },
    { dir: ARCHIVE, now: new Date("2026-11-10T08:00:00.000Z") }
  );
});
afterAll(store);

const read = async (
  name: "fetch" | "search",
  args: object,
  server: ReturnType<typeof buildServer>,
  agent?: string
) => {
  const tool = MEMORY_READ_TOOLS.find((t) => t.name === name);
  if (!tool) {
    throw new Error(`no tool ${name}`);
  }
  const caller = { can: capabilitiesAtConnector(server, agent), server };
  const said: unknown = await Reflect.apply(tool.run, undefined, [
    args,
    caller,
  ]);
  return JSON.stringify(said);
};
const callers = () => {
  const main = buildServer("reads");
  main.isMainSession = true;
  return [
    { isTold: true, server: buildServer(), who: "his app" },
    { isTold: true, server: main, who: "his main session" },
    { agent: "agt_1", isTold: false, server: buildServer(), who: "paired" },
    { isTold: false, server: buildServer("reads"), who: "a registered agent" },
  ];
};

test("screen-words-only-for-him: search finds his screen's words for his own reads alone", async () => {
  for (const { agent, isTold, server, who } of callers()) {
    const found = await read(
      "search",
      { query: "marbeck lease" },
      server,
      agent
    );
    expect(found.includes("ends in June"), who).toBe(isTold);
  }
});

test("screen-words-only-for-him: fetch opens them for his own reads alone", async () => {
  for (const { agent, isTold, server, who } of callers()) {
    const found = await read("fetch", { id: "screen-words:1" }, server, agent);
    expect(found.includes("ends in June"), who).toBe(isTold);
  }
});

test("search-query-schema: accepts 1-char CJK/Thai queries while keeping 2-char minimum for Latin", () => {
  const searchTool = MEMORY_READ_TOOLS.find((t) => t.name === "search");
  if (!searchTool) {
    throw new Error("no search tool");
  }
  expect(searchTool.input.safeParse({ query: "猫" }).success).toBe(true);
  expect(searchTool.input.safeParse({ query: "ก" }).success).toBe(true);
  expect(searchTool.input.safeParse({ query: "ab" }).success).toBe(true);
  expect(searchTool.input.safeParse({ query: "a" }).success).toBe(false);
  expect(searchTool.input.safeParse({ query: "  " }).success).toBe(false);
});
