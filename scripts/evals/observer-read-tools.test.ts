import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { APP_FOLDERS } from "@life/server/src/core/platform";
import { MATTER_OBSERVER_PROMPT } from "@life/server/src/memory/observer/matter-observer";
import type { Llm } from "@life/server/src/models/contract/model-call";
import { promptTextOf } from "@life/server/src/models/prompt-parts";
import { matterNowFixture } from "@life/server/src/test-data/test-matters";
import { z } from "zod";

import type { SampleItem } from "./compare-observer-prompts";
import { parseSample, readersOf } from "./compare-observer-prompts";
import type { EvalCase, FakeRunners } from "./compare-observer-tools";
import {
  loadEvalCases,
  runComparison,
  runEvalCase,
} from "./compare-observer-tools";
import {
  assertNotLiveDirs,
  createReadToolExecutor,
  OBSERVER_TOOL_NAMES,
  startObserverMcpServer,
  toolsPromptOf,
} from "./observer-tools-runner";

const FAKE_LLM: Llm = { engine: "openrouter", model: "synthetic/test-model" };
const ARRIVED = "2026-12-02T10:00:00Z";
const LINE = {
  at: "2026-12-02T09:00:00Z",
  channel: "whatsapp",
  chat: "33600000001@s.whatsapp.net",
  people: ["person:p-one"],
  ref: "msg:whatsapp|m1",
  text: "09:00 P One: Can you pay invoice 42819 (250 EUR) by Friday?",
};

const sampleCase = (id: string, over: object = {}): EvalCase => {
  const [sample] = parseSample(
    JSON.stringify([
      {
        arrivedAt: ARRIVED,
        id,
        items: [LINE],
        kind: "money",
        records: [
          {
            at: "2026-12-01T09:00:00Z",
            channel: "gmail",
            ref: "msg:gmail|receipt-before",
            text: "Payment confirmation for invoice 42819 received.",
          },
          {
            at: "2026-12-05T09:00:00Z",
            channel: "gmail",
            ref: "msg:gmail|receipt-after",
            text: "Late record after arrivedAt that must never be visible.",
          },
        ],
        ...over,
      },
    ])
  );
  if (sample === undefined) {
    throw new Error(`missing sample ${id}`);
  }
  return { id, kind: sample.kind, sample };
};

const VALID_OPEN = {
  action: "open",
  delivery: "private",
  evidence: "strong",
  followedFor: "money",
  goal: "Pay invoice 42819",
  impact: "medium",
  matterKey: "invoice-42819",
  sources: [
    {
      at: LINE.at,
      channel: "whatsapp",
      quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
      ref: LINE.ref,
    },
  ],
  steps: [{ kind: "to_do", ref: LINE.ref, text: "Pay invoice 42819" }],
  title: "Pay invoice 42819",
};

const basePrompt = () =>
  promptTextOf(readFileSync(`prompts/${MATTER_OBSERVER_PROMPT}.md`, "utf8"));

test("toolsPromptOf replaces only read-request instructions and preserves domain rules", () => {
  const base = basePrompt();
  const tools = toolsPromptOf(base);
  expect(tools).not.toBe(base);
  expect(tools).toContain("read_search");
  expect(tools).toContain("read_unit");
  expect(tools).not.toContain("Option A — request more reads");
  expect(tools).toContain("## Safety");
  expect(tools).toContain("## What Life follows");
  expect(tools).toContain("## Actions, delivery, and closure");
});

test("tools arm cannot reach anything beyond the 6 read-only observer tools, enforces limits, and cuts reads at arrival", async () => {
  const evalCase = sampleCase("mcp-isolation");
  if (evalCase.sample === undefined) {
    throw new Error("missing sample");
  }
  const executor = createReadToolExecutor({
    byId: new Map(),
    lookup: [],
    maxReads: 2,
    maxTotalBytes: 260,
    readers: readersOf(evalCase.sample),
  });

  // Unknown / write / shell tools are refused outright.
  for (const forbidden of [
    "bash",
    "shell",
    "write_file",
    "web_search",
    "submit_request_for_owner",
  ]) {
    await expect(executor.call(forbidden, {})).rejects.toThrow(
      `refused unknown tool: ${forbidden}`
    );
  }

  // Loopback MCP server enforces bearer auth and exposes ONLY the 6 read-only tools.
  const mcp = startObserverMcpServer(executor);
  try {
    const unauth = await fetch(mcp.url, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(unauth.status).toBe(401);

    const wrongPath = await fetch(`http://127.0.0.1:${mcp.port}/other`, {
      headers: { authorization: `Bearer ${mcp.token}` },
      method: "POST",
    });
    expect(wrongPath.status).toBe(404);

    const listRes = await fetch(mcp.url, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/list",
        params: {},
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcp.token}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    expect(listRes.status).toBe(200);
    const rawList = await listRes.text();
    const dataLine =
      rawList
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5)
        .trim() ?? rawList;
    const listBody = z
      .object({
        result: z.object({
          tools: z.array(
            z.object({
              annotations: z
                .object({
                  destructiveHint: z.boolean().optional(),
                  readOnlyHint: z.boolean().optional(),
                })
                .optional(),
              name: z.string(),
            })
          ),
        }),
      })
      .parse(JSON.parse(dataLine));
    const names = listBody.result.tools
      .map((t) => t.name)
      .toSorted((a, b) => a.localeCompare(b));
    expect(names).toEqual(
      [...OBSERVER_TOOL_NAMES].toSorted((a, b) => a.localeCompare(b))
    );
    for (const t of listBody.result.tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
    }

    // Calling a valid read tool works and respects the byte budget and maxReads cap.
    const first = await executor.call("read_search", { query: "invoice" });
    expect(first).toContain("msg:gmail|receipt-before");
    expect(executor.readsMade).toBe(1);
    const second = await executor.call("read_appointments", {});
    expect(second).toContain("status");
    expect(executor.readsMade).toBe(2);
    // 3rd call hits maxReads cap.
    const third = await executor.call("read_payments", {});
    expect(JSON.parse(third)).toEqual({
      reason: "max_reads_exceeded",
      status: "unavailable",
    });
  } finally {
    await mcp.stop();
  }
});

test("both arms refuse the exact same invalid answer through production observeMatter", async () => {
  const evalCase = sampleCase("invalid-answer");
  const invalidAnswer = {
    actions: [
      {
        ...VALID_OPEN,
        sources: [
          {
            at: LINE.at,
            channel: "whatsapp",
            quote: "fabricated quote never read",
            ref: "msg:whatsapp|does-not-exist",
          },
        ],
      },
    ],
  };
  const runners: FakeRunners = {
    askJson: () =>
      Promise.resolve({
        answer: invalidAnswer,
        tokens: { cached: 10, input: 100, output: 20 },
      }),
    askTools: () =>
      Promise.resolve({
        answer: invalidAnswer,
        calls: 1,
        tokens: { cached: 10, input: 100, output: 20 },
      }),
  };

  const jsonRes = await runEvalCase({
    arm: "json",
    evalCase,
    llm: FAKE_LLM,
    maxCalls: 6,
    runners,
    system: "json-system",
  });
  const toolsRes = await runEvalCase({
    arm: "tools",
    evalCase,
    llm: FAKE_LLM,
    maxCalls: 6,
    runners,
    system: "tools-system",
  });

  expect(jsonRes.refused).toBeGreaterThan(0);
  expect(toolsRes.refused).toBe(jsonRes.refused);
  expect(toolsRes.rejections).toEqual(jsonRes.rejections);
  expect(jsonRes.opened).toBe(false);
  expect(toolsRes.opened).toBe(false);
});

test("tools arm reads via tool executor, cuts late records at arrival, and writes nothing to matter log or index", async () => {
  const matterLog = join(OWNER_DATA_DIR, "memory", "matter-log.jsonl");
  const matterIndex = join(LIFE_STATE_DIR, "memory", "matter-index.sqlite");
  const logBefore = existsSync(matterLog)
    ? readFileSync(matterLog, "utf8")
    : null;
  const indexExistedBefore = existsSync(matterIndex);

  const openMatter = matterNowFixture({
    at: "2026-12-01T08:00:00Z",
    goal: "Pay invoice 42819",
    id: "matter_0000000000f1",
    origin: "inferred",
    people: ["person:p-one"],
    primary: { at: "2026-12-01T08:00:00Z", ref: "msg:whatsapp|m0" },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|m0" }],
  });
  const evalCase = sampleCase("tool-read-close", { matters: [openMatter] });
  const observedSearchPayloads: string[] = [];

  const runners: FakeRunners = {
    askJson: () =>
      Promise.resolve({
        answer: { actions: [] },
        tokens: { cached: 0, input: 50, output: 10 },
      }),
    askTools: async ({ executor }) => {
      const searchOut = await executor.call("read_search", {
        query: "invoice",
      });
      observedSearchPayloads.push(searchOut);
      return {
        answer: {
          actions: [
            {
              action: "close",
              ending: "done",
              id: openMatter.id,
              refs: [
                {
                  at: "2026-12-01T09:00:00Z",
                  channel: "gmail",
                  quote: "Payment confirmation for invoice 42819 received.",
                  ref: "msg:gmail|receipt-before",
                },
              ],
            },
          ],
        },
        calls: 2,
        tokens: { cached: 20, input: 120, output: 40 },
      };
    },
  };

  const toolsRes = await runEvalCase({
    arm: "tools",
    evalCase,
    llm: FAKE_LLM,
    maxCalls: 6,
    runners,
    system: "tools-system",
  });

  expect(toolsRes.error).toBeUndefined();
  expect(toolsRes.reads).toBe(1);
  expect(toolsRes.calls).toBe(2);
  expect(toolsRes.closedIds).toEqual([openMatter.id]);
  expect(observedSearchPayloads[0]).toContain("msg:gmail|receipt-before");
  expect(observedSearchPayloads[0]).not.toContain("msg:gmail|receipt-after");

  // No write to matter log or matter index occurred.
  const logAfter = existsSync(matterLog)
    ? readFileSync(matterLog, "utf8")
    : null;
  expect(logAfter).toBe(logBefore);
  expect(existsSync(matterIndex)).toBe(indexExistedBefore);
});

test("live OWNER_DATA_DIR and LIFE_STATE_DIR are refused before any run", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "life-obs-live-guard-"));
  try {
    expect(() => assertNotLiveDirs(APP_FOLDERS.data, scratch)).toThrow(
      "live OWNER_DATA_DIR"
    );
    expect(() => assertNotLiveDirs(join(homedir(), "Life"), scratch)).toThrow(
      "live OWNER_DATA_DIR"
    );
    expect(() => assertNotLiveDirs(scratch, APP_FOLDERS.state)).toThrow(
      "live LIFE_STATE_DIR"
    );

    let called = false;
    await expect(
      runComparison({
        blindMapPath: join(scratch, "blind.json"),
        cases: [sampleCase("blocked")],
        llm: FAKE_LLM,
        maxCalls: 4,
        outPath: join(scratch, "out.jsonl"),
        ownerDataDir: join(homedir(), "Life"),
        runners: {
          askJson: () => {
            called = true;
            return Promise.resolve({
              answer: { actions: [] },
              tokens: { cached: 0, input: 1, output: 1 },
            });
          },
          askTools: () => {
            called = true;
            return Promise.resolve({
              answer: { actions: [] },
              calls: 1,
              tokens: { cached: 0, input: 1, output: 1 },
            });
          },
        },
        stateDir: scratch,
        systems: { json: "j", tools: "t" },
      })
    ).rejects.toThrow("live OWNER_DATA_DIR");
    expect(called).toBe(false);
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
});

test("resume skips completed items after --max-calls stop and writes blind A/B disagreements separately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-obs-resume-"));
  try {
    const outPath = join(dir, "results.jsonl");
    const blindMapPath = join(dir, "blind-map.json");
    const cases = [sampleCase("item-1"), sampleCase("item-2")];
    const invoked: string[] = [];

    const runners: FakeRunners = {
      askJson: ({ id }) => {
        invoked.push(`json:${id}`);
        return Promise.resolve({
          answer: { actions: id === "item-1" ? [VALID_OPEN] : [] },
          tokens: { cached: 5, input: 80, output: 20 },
        });
      },
      askTools: ({ input }) => {
        const parsed = z
          .object({ items: z.array(z.object({ ref: z.string() })) })
          .parse(input);
        const tag = invoked.filter((x) => x.startsWith("tools:")).length;
        invoked.push(`tools:${tag}:${parsed.items.length}`);
        // Agree on item-1, disagree on item-2 (tools opens, json does not).
        return Promise.resolve({
          answer: { actions: [VALID_OPEN] },
          calls: 1,
          tokens: { cached: 8, input: 90, output: 25 },
        });
      },
    };

    // First run capped at 2 calls: completes item-1 (json + tools) and stops before item-2.
    const first = await runComparison({
      blindMapPath,
      cases,
      llm: FAKE_LLM,
      maxCalls: 2,
      outPath,
      ownerDataDir: dir,
      runners,
      stateDir: dir,
      systems: { json: "sys-json", tools: "sys-tools" },
    });
    expect(first.stoppedEarly).toBe(true);
    expect(first.callsUsed).toBe(2);
    expect(first.items).toHaveLength(2);
    expect(invoked).toHaveLength(2);

    // Second run resumes from outPath: item-1 is NOT re-run, only item-2 runs.
    const second = await runComparison({
      blindMapPath,
      cases,
      llm: FAKE_LLM,
      maxCalls: 4,
      outPath,
      ownerDataDir: dir,
      runners,
      stateDir: dir,
      systems: { json: "sys-json", tools: "sys-tools" },
    });
    expect(second.stoppedEarly).toBe(false);
    expect(second.callsUsed).toBe(2);
    expect(second.items).toHaveLength(4);
    expect(invoked).toHaveLength(4);

    // Disagreement on item-2 appears blindly as A and B, with mapping in separate file.
    expect(second.disagreements).toHaveLength(1);
    const [diff] = second.disagreements;
    expect(diff?.id).toBe("item-2");
    expect("arm" in (diff?.A ?? {})).toBe(false);
    expect("arm" in (diff?.B ?? {})).toBe(false);

    const mapping = z
      .array(z.object({ A: z.string(), B: z.string(), id: z.string() }))
      .parse(JSON.parse(readFileSync(blindMapPath, "utf8")));
    expect(mapping).toHaveLength(1);
    expect(mapping[0]?.id).toBe("item-2");
    expect(
      [mapping[0]?.A ?? "", mapping[0]?.B ?? ""].toSorted((a, b) =>
        a.localeCompare(b)
      )
    ).toEqual(["json", "tools"]);

    // Totals report calls, tokens (with cached), seconds, reads, refused, recall, precision, nudges.
    const toolsSummary = second.totals.find((t) => t.arm === "tools");
    expect(toolsSummary).toMatchObject({
      calls: 2,
      items: 2,
      recall: 1,
      refused: 0,
      tokens: { cached: 16, input: 180, output: 50 },
    });

    // Existing matter-fixtures directory loads cleanly as EvalCases.
    const fixtureCases = loadEvalCases(
      join(import.meta.dir, "matter-fixtures")
    );
    expect(fixtureCases).toHaveLength(8);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
