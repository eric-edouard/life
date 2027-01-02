import { describe, expect, it, spyOn, test } from "bun:test";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { clock } from "../../core/clock";
import { insideDataTagOf } from "../../core/data-tag";
import { logEvents, logFileOf } from "../../core/log";
import { lap } from "../../core/trace";
import { CONNECTOR_TOOLS } from "./mcp";
import type { ToolAnswer } from "./mcp-tool";
import { answerPageOf, lifeServerOf, tool, withinBudgetOf } from "./mcp-tool";

test("the budget's cut, measured once per item, is the one halving each whole serialization found", () => {
  const read = {
    requestsForOwner: Array.from({ length: 123 }, (_, i) => ({
      ref: `dec_/${i}`,
      text: "x".repeat(i % 7 === 0 ? 300 : 40),
    })),
    other: [1, 2],
    total: 123,
  };
  // The serialization it replaced: the whole cut object at each halving.
  const halvedOf = (budget: number) => {
    let kept = read.requestsForOwner.length;
    let text = JSON.stringify(read);
    while (text.length > budget && kept > 1) {
      kept = Math.ceil(kept / 2);
      text = JSON.stringify({
        ...read,
        cut: {
          field: "requestsForOwner",
          kept,
          of: 123,
          why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
        },
        requestsForOwner: read.requestsForOwner.slice(0, kept),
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
  const VersionedEnvelope = z.object({
    result: z.object({
      content: z.tuple([z.object({ text: z.string() })]),
    }),
  });
  const VersionedBody = z
    .object({
      list: z.array(z.string()).optional(),
      own: z.number().nullable().optional(),
      unchanged: z.boolean().optional(),
      version: z.string(),
    })
    .loose();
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
    const body = VersionedEnvelope.parse(
      JSON.parse(text.slice(text.indexOf("{")))
    );
    return VersionedBody.parse(JSON.parse(body.result.content[0].text));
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
  // The five reads his apps keep in sync: a fixture dropping one fails here.
  expect(
    CONNECTOR_TOOLS.filter((t) => t.versioned)
      .map((t) => t.name)
      .sort()
  ).toStrictEqual([
    "read_agent_work",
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
  mode: "connector" | "registered-agent-tools" | "reads",
  access: "read" | "write",
  data: ToolAnswer,
  args: {
    input?: object;
    agent?: boolean;
    budget?: number;
    pagesInRun?: true;
    versioned?: true;
  } = {}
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
    budget: args.budget,
    pagesInRun: args.pagesInRun,
    versioned: args.versioned,
    name: "bounded_fixture",
    says: "Fixture",
    paged: "items",
    input: z.object({
      word: z.string().transform((word) => {
        seen.validations += 1;
        return word.toUpperCase();
      }),
    }),
    run: (input: { word: string }, caller) => {
      seen.own = input;
      return Promise.resolve(
        args.pagesInRun
          ? answerPageOf(data, "items", caller.page?.limit, caller.page?.cursor)
          : data
      );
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
  const { result } = z
    .object({
      result: z.object({
        content: z.tuple([z.object({ text: z.string() })]),
        isError: z.boolean(),
      }),
    })
    .parse(JSON.parse(text.slice(text.indexOf("{"))));
  return { result, ...seen };
};
const agentCalls = [
  ["reads", "read"],
  ["registered-agent-tools", "write"],
  ["registered-agent-tools", "read"],
  ["connector", "read"],
  ["connector", "write"],
] as const;
describe("connector-budgets-and-no-cast", () => {
  it("validates transformed tool arguments once and retains every owner app row beyond 500k characters", async () => {
    const { result, validations, own } = await callFixture(
      "connector",
      "read",
      LIST
    );
    expect(validations).toBe(1);
    expect(own).toStrictEqual({ word: "HELLO" });
    expect(
      z
        .object({ items: z.array(z.unknown()) })
        .parse(JSON.parse(result.content[0].text)).items
    ).toStrictEqual(LIST.items);
  });
  it("budgets agent reads and writes on both agent server modes", async () => {
    const responses = await Promise.all(
      agentCalls.map(([mode, access]) =>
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
      answers.map((data) =>
        callFixture("registered-agent-tools", "write", data)
      )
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

const PAGE_BUDGET = 1000;
const PAGE_ROW_CHARS = 150;
const LONE_SURROGATE_ESCAPE = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/u;
const pageData = {
  items: Array.from({ length: 20 }, (_, id) => ({
    id,
    text: "x".repeat(PAGE_ROW_CHARS),
  })),
};
interface FixturePage {
  chars: number;
  from: number;
  items: { id: number }[];
  next?: string;
}
const FixturePageBody = z.object({
  items: z.array(z.object({ id: z.number() }).loose()),
  next: z.string().optional(),
});
const collectPages = async (
  isPagedInRun: true | undefined,
  cursor?: string
): Promise<FixturePage[]> => {
  const { result } = await callFixture("connector", "read", pageData, {
    agent: true,
    budget: PAGE_BUDGET,
    pagesInRun: isPagedInRun,
    input: { cursor, limit: 8 },
  });
  const parsed = FixturePageBody.parse(
    JSON.parse(insideDataTagOf(result.content[0].text))
  );
  const page: FixturePage = {
    ...parsed,
    from: Number(cursor ?? 0),
    chars: result.content[0].text.length,
  };
  return [
    page,
    ...(page.next !== undefined &&
    Number(page.next) > page.from &&
    Number(page.next) < pageData.items.length
      ? await collectPages(isPagedInRun, page.next)
      : []),
  ];
};

describe("connector-budget-cursor-no-skip", () => {
  it.each([undefined, true] as const)(
    "continues after kept rows including final pages (reader paging: %s)",
    async (isPagedInRun) => {
      const pages = await collectPages(isPagedInRun);
      expect(
        pages.flatMap((page) => page.items.map((row) => row.id))
      ).toStrictEqual(pageData.items.map((row) => row.id));
      expect(pages.every((page) => page.chars <= PAGE_BUDGET)).toBe(true);
      expect(
        pages
          .slice(0, -1)
          .every((page) => Number(page.next) === page.from + page.items.length)
      ).toBe(true);
      const { result } = await callFixture("connector", "read", pageData, {
        budget: PAGE_BUDGET,
        pagesInRun: isPagedInRun,
      });
      expect(
        FixturePageBody.parse(JSON.parse(result.content[0].text)).items
      ).toStrictEqual(pageData.items);
    }
  );
});

const malformed = {
  text: "before \uD835 after \uDFFF",
  nested: ["\uD835", "😀"],
};
const wellFormed = { text: "before � after �", nested: ["�", "😀"] };
const SurrogateBody = z.object({
  nested: z.array(z.string()),
  text: z.string(),
  version: z.string(),
});
describe("mcp-json-well-formed-surrogates", () => {
  it.each([false, true])(
    "sanitizes responses and versions (agent: %s)",
    async (agent) => {
      const [bad, clean] = await Promise.all([
        callFixture("connector", "read", malformed, { agent, versioned: true }),
        callFixture("connector", "read", wellFormed, {
          agent,
          versioned: true,
        }),
      ]);
      const text = insideDataTagOf(bad.result.content[0].text);
      const parsed = SurrogateBody.parse(JSON.parse(text));
      expect(text).not.toMatch(LONE_SURROGATE_ESCAPE);
      expect(parsed.text).toBe(wellFormed.text);
      expect(parsed.nested).toStrictEqual(wellFormed.nested);
      expect(
        SurrogateBody.parse(
          JSON.parse(insideDataTagOf(clean.result.content[0].text))
        ).version
      ).toBe(parsed.version);
    }
  );
  it("sanitizes plain words and budget cuts too", () => {
    expect(withinBudgetOf("\uD835", WORDS_BUDGET)).toBe("�");
    expect(
      withinBudgetOf(
        { items: Array.from({ length: 20 }, () => malformed) },
        WORDS_BUDGET
      )
    ).not.toMatch(LONE_SURROGATE_ESCAPE);
  });
});

// Regression case gateway-freeze-names-its-read (23 Dec 2026): a read held the phone's other requests for seconds and its line never said in which part.
test("gateway-freeze-names-its-read: a call over a second says its processor time and its slow parts; a quick one doesn't", async () => {
  let at = 0;
  const now = spyOn(performance, "now").mockImplementation(() => at);
  const server = lifeServerOf(
    "connector",
    new McpServer({ name: "test", version: "1" })
  );
  tool(server, {
    access: "read",
    input: z.object({ ms: z.int() }),
    name: "made_up_slow_read",
    run: async ({ ms }) => {
      at += 20;
      lap("quick");
      await Promise.resolve();
      at += ms;
      lap("matters", 12);
      if (ms === 2000) {
        at += 300;
        throw new Error("a made-up failure");
      }
      at += 60;
      return {
        toJSON: () => {
          at += 200;
          return {};
        },
      };
    },
    says: "A made-up read.",
  });
  try {
    for (const ms of [700, 1500, 2000]) {
      const response = await createMcpHandler(() => server.mcp).fetch(
        new Request("https://life.example.test/mcp", {
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "tools/call",
            params: { arguments: { ms }, name: "made_up_slow_read" },
          }),
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          method: "POST",
        })
      );
      await response.text();
    }
  } finally {
    now.mockRestore();
  }
  const [quick, slow, failed] = logEvents(
    logFileOf(clock().toISOString()),
    "mcp.call"
  ).filter((e) => e.tool === "made_up_slow_read");
  // What the read named no part of, then its answer turned into text.
  expect(slow).toMatchObject({ "ms.text": 200 });
  expect(quick).toMatchObject({ ms: 980 });
  expect(quick).not.toHaveProperty("cpuMs");
  expect(quick).not.toHaveProperty(["ms.matters"]);
  expect(slow).toMatchObject({
    ms: 1780,
    "ms.read": 60,
    "ms.matters": 1500,
    "n.matters": 12,
  });
  expect(slow?.cpuMs).toBeNumber();
  expect(slow).not.toHaveProperty(["ms.quick"]);
  // A slow read that failed is no slow text.
  expect(failed).toMatchObject({ "ms.matters": 2000, "ms.read": 300 });
  expect(failed).not.toHaveProperty(["ms.text"]);
});
