import { describe, expect, it, test } from "bun:test";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CONNECTOR_TOOLS } from "./mcp";
import type { ToolAnswer } from "./mcp-tool";
import { answerPageOf, lifeServerOf, tool, withinBudgetOf } from "./mcp-tool";

test("the budget's cut, measured once per item, is the one halving each whole serialization found", () => {
  const read = {
    decisions: Array.from({ length: 123 }, (_, i) => ({
      ref: `dec_/${i}`,
      text: "x".repeat(i % 7 === 0 ? 300 : 40),
    })),
    other: [1, 2],
    total: 123,
  };
  // The serialization it replaced: the whole cut object at each halving.
  const halvedOf = (budget: number) => {
    let kept = read.decisions.length;
    let text = JSON.stringify(read);
    while (text.length > budget && kept > 1) {
      kept = Math.ceil(kept / 2);
      text = JSON.stringify({
        ...read,
        cut: {
          field: "decisions",
          kept,
          of: 123,
          why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
        },
        decisions: read.decisions.slice(0, kept),
      });
    }
    return text;
  };
  for (const budget of [300, 999, 1000, 4321, 8000, 9500, 12_000]) {
    const expected = halvedOf(budget);
    const actual = withinBudgetOf(read, budget);
    expect(actual.length).toBeLessThanOrEqual(budget);
    expect(expected.length <= budget ? actual : "bounded refusal").toBe(
      expected.length <= budget ? expected : "bounded refusal"
    );
  }
});

test("a paged read gives the page asked for with the next cursor, and stays whole when no page is asked", () => {
  const read = { sections: ["s"], todoItems: ["a", "b", "c", "d", "e"] };
  expect(answerPageOf(read, "todoItems")).toBe(read);
  expect(answerPageOf(read, "todoItems", 2)).toStrictEqual({
    next: "2",
    sections: ["s"],
    todoItems: ["a", "b"],
  });
  expect(answerPageOf(read, "todoItems", 2, "4")).toStrictEqual({
    sections: ["s"],
    todoItems: ["e"],
  });
  expect(answerPageOf(read, "todoItems", undefined, "3")).toStrictEqual({
    sections: ["s"],
    todoItems: ["d", "e"],
  });
  expect(answerPageOf("text", "todoItems", 2)).toBe("text");
});

test("versioned-read-if-not: a versioned read answers its version, only {version, unchanged} for that version, and its run never sees ifNot", async () => {
  const server = lifeServerOf(
    "connector",
    new McpServer({ name: "test", version: "1" })
  );
  const seen: unknown[] = [];
  let list = ["a", "b"];
  tool(server, {
    access: "read",
    input: z.object({ limit: z.int().optional() }),
    name: "made_up_read",
    run: (args) => {
      seen.push(args);
      return Promise.resolve({ list, own: args.limit ?? null });
    },
    says: "A made-up read.",
    versioned: true,
  });
  const call = async (args: Record<string, unknown>) => {
    const response = await createMcpHandler(() => server.mcp).fetch(
      new Request("https://life.example.test/mcp", {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            _meta: {
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": {
                name: "phone",
                version: "1",
              },
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            },
            arguments: args,
            name: "made_up_read",
          },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-method": "tools/call",
          "mcp-name": "made_up_read",
          "mcp-protocol-version": "2026-07-28",
        },
        method: "POST",
      })
    );
    const text = await response.text();
    const body = JSON.parse(text.slice(text.indexOf("{")));
    return JSON.parse(body.result.content[0].text);
  };
  const first = await call({ limit: 3 });
  expect(first).toStrictEqual({
    list: ["a", "b"],
    own: 3,
    version: first.version,
  });
  expect(await call({ ifNot: first.version, limit: 3 })).toStrictEqual({
    unchanged: true,
    version: first.version,
  });
  list = ["a"];
  const changed = await call({ ifNot: first.version, limit: 3 });
  expect(changed.list).toStrictEqual(["a"]);
  expect(changed.version).not.toBe(first.version);
  expect(seen).toStrictEqual([{ limit: 3 }, { limit: 3 }, { limit: 3 }]);
  // The four reads his apps keep in sync: a fixture dropping one fails here.
  expect(
    CONNECTOR_TOOLS.filter((t) => t.versioned)
      .map((t) => t.name)
      .sort()
  ).toStrictEqual([
    "read_instructions",
    "read_people_and_organizations",
    "read_registered_agents",
    "read_settings",
  ]);
});

/** A read's budget in characters, and how far past it a cut answer may run (its note). */
const WORDS_BUDGET = 1000;
const NOTE_ROOM = 200;

describe("connector-string-answers-budgeted", () => {
  it("a read in words past the budget keeps its head and says what was cut; within it, whole", () => {
    const words = "a long range of payments ".repeat(WORDS_BUDGET);
    const cut = withinBudgetOf(words, WORDS_BUDGET);
    expect(cut.startsWith(words.slice(0, WORDS_BUDGET - NOTE_ROOM))).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(WORDS_BUDGET);
    expect(cut).toContain(`[cut: of ${words.length} characters`);
    expect(withinBudgetOf("short", WORDS_BUDGET)).toBe("short");
  });
});

const AGENT_CHARACTERS = 30_000;
const LARGE_WORDS = 40_000;
const MANY_ITEMS = 1000;
const ITEM_CHARACTERS = 600;
const LIST = {
  items: Array.from({ length: MANY_ITEMS }, (_, id) => ({
    id,
    words: "x".repeat(ITEM_CHARACTERS),
  })),
};
interface FixtureResult {
  content: [{ text: string }];
  isError: boolean;
}
const fixtureRequestOf = (input: object | undefined): Request =>
  new Request("https://life.example.test/mcp", {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        _meta: {
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": {
            name: "fixture",
            version: "1",
          },
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        },
        name: "bounded_fixture",
        arguments: { word: "hello", ...input },
      },
    }),
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-method": "tools/call",
      "mcp-name": "bounded_fixture",
      "mcp-protocol-version": "2026-07-28",
    },
    method: "POST",
  });

const callFixture = async (
  mode: "connector" | "door" | "reads",
  access: "read" | "write",
  data: ToolAnswer,
  args: { input?: object; agent?: boolean } = {}
): Promise<{ result: FixtureResult; validations: number; own: unknown }> => {
  const server = lifeServerOf(
    mode,
    new McpServer({ name: "fixture", version: "1" })
  );
  const seen: { validations: number; own: unknown } = {
    validations: 0,
    own: undefined,
  };
  tool(server, {
    access,
    name: "bounded_fixture",
    says: "Fixture",
    paged: "items",
    input: z.object({
      word: z.string().transform((word) => {
        seen.validations += 1;
        return word.toUpperCase();
      }),
    }),
    run: (input: { word: string }) => {
      seen.own = input;
      return Promise.resolve(data);
    },
  });
  const response = await createMcpHandler(() => server.mcp).fetch(
    fixtureRequestOf(args.input),
    args.agent === true
      ? {
          authInfo: {
            token: "fixture-token",
            clientId: "fixture",
            scopes: [],
            extra: { agent: "fixture-agent" },
          },
        }
      : {}
  );
  const text = await response.text();
  const { result } = JSON.parse(text.slice(text.indexOf("{")));
  return { result, ...seen };
};
describe("connector-budgets-and-no-cast", () => {
  it("validates transformed tool arguments once and retains every owner app row beyond 500k characters", async () => {
    const { result, validations, own } = await callFixture(
      "connector",
      "read",
      LIST
    );
    expect(validations).toBe(1);
    expect(own).toStrictEqual({ word: "HELLO" });
    expect(JSON.parse(result.content[0].text).items).toStrictEqual(LIST.items);
  });
  it("budgets agent reads and writes on both agent server modes", async () => {
    const responses = await Promise.all(
      (
        [
          ["reads", "read"],
          ["door", "write"],
          ["door", "read"],
          ["connector", "read"],
          ["connector", "write"],
        ] as const
      ).map(([mode, access]) =>
        callFixture(mode, access, LIST, { agent: true })
      )
    );
    for (const { result, validations, own } of responses) {
      expect(result.isError).toBe(false);
      expect(validations).toBe(1);
      expect(own).toStrictEqual({ word: "HELLO" });
      expect(result.content[0].text.length).toBeLessThanOrEqual(
        AGENT_CHARACTERS
      );
    }
  });
  it("also bounds bare arrays, words and objects without a list", async () => {
    const answers = [
      "words".repeat(LARGE_WORDS),
      ["x".repeat(LARGE_WORDS)],
      { body: "x".repeat(LARGE_WORDS) },
    ];
    const responses = await Promise.all(
      answers.map((data) => callFixture("door", "write", data))
    );
    for (const { result } of responses) {
      expect(result.content[0].text.length).toBeLessThanOrEqual(
        AGENT_CHARACTERS
      );
      expect(result.content[0].text).toContain("cut");
    }
  });
  it("refuses unknown arguments before running the tool", async () => {
    const { result, own } = await callFixture("connector", "read", LIST, {
      input: { unexpected: true },
    });
    expect(result.isError).toBe(true);
    expect(own).toBeUndefined();
    expect(result.content[0].text).toContain("Unknown argument");
  });
});
