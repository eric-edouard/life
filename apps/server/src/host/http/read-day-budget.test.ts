import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { INDEX } from "../../memory/store/memory-paths";
import { buildIndex } from "../../test-data/build-index";
import {
  verdict as unitVerdict,
  unit as voiceUnit,
} from "../../test-data/record-fixtures";
import { buildServer } from "./mcp";

const READ_BUDGET = 30_000;
const DAY_CURSOR_PATTERN = /Cursor: (?<cursor>day:[^\s]+)/u;
const UNIT_COUNT = 600;
const UNIT_ID_OFFSET = 501;
const UNIT_ID_PAD = 12;
const ITEM_NUM_PAD = 3;
const MAX_PAGES = 10;
const OFFSET_PARTS = 4;
const DATA_PREFIX_LEN = 5;

const ReadsReply = z.object({
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
    })
    .optional(),
});

const callReadsTool = async (
  handler: ReturnType<typeof createMcpHandler>,
  name: string,
  args: Record<string, unknown>
): Promise<string> => {
  const res = await handler.fetch(
    new Request("http://127.0.0.1/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const raw = await res.text();
  const data = raw.split("\n").find((line) => line.startsWith("data:"));
  const parsed = ReadsReply.parse(
    JSON.parse(
      data !== undefined && data !== "" ? data.slice(DATA_PREFIX_LEN) : raw
    )
  );
  return (parsed.result?.content ?? []).map((c) => c.text ?? "").join("");
};

const seedBudgetDay = (day: string): void => {
  const units = Array.from({ length: UNIT_COUNT }, (_, i) =>
    voiceUnit({
      date: day,
      end: `${day}T11:00:00Z`,
      id: `unit_${String(i + UNIT_ID_OFFSET).padStart(UNIT_ID_PAD, "0")}`,
      start: `${day}T10:00:00Z`,
      title: `Budget item #${String(i + 1).padStart(ITEM_NUM_PAD, "0")} — evidence`,
    })
  );
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set(units.map((u) => u.id)),
      retired: new Map(),
      standing: new Map(),
    },
    units.map((u) => ({
      unit: u,
      verdict: unitVerdict(u, { topics: ["budget-test"] }),
    }))
  );
};

describe("read_day connector budget pagination", (): void => {
  test("oversized section pages through the 30k reads budget without truncating tail or cursor", async (): Promise<void> => {
    const day = "2026-12-18";
    seedBudgetDay(day);
    const handler = createMcpHandler(() => buildServer("reads").mcp);
    try {
      const fetchPage = async (
        cursor: string | undefined,
        collected: string[]
      ): Promise<string[]> => {
        if (collected.length >= MAX_PAGES) {
          return collected;
        }
        const text = await callReadsTool(handler, "read_day", {
          ...(cursor !== undefined && cursor !== "" ? { cursor } : {}),
          date: day,
          sections: ["units"],
        });
        expect(text.length).toBeLessThan(READ_BUDGET);
        expect(text).not.toContain("characters omitted");
        const found = DAY_CURSOR_PATTERN.exec(text)?.groups?.cursor;
        expect(found).toBeDefined();
        if (
          found === undefined ||
          found === "" ||
          found.split(":").length < OFFSET_PARTS
        ) {
          return [...collected, text];
        }
        return await fetchPage(found, [...collected, text]);
      };
      const pageTexts = await fetchPage(undefined, []);
      expect(pageTexts.length).toBeGreaterThan(1);
      const joined = pageTexts.join("\n");
      expect(joined).toContain("Budget item #001");
      expect(joined).toContain(
        `Budget item #${String(UNIT_COUNT).padStart(ITEM_NUM_PAD, "0")}`
      );
    } finally {
      await rm(INDEX, { force: true });
    }
  });
});
