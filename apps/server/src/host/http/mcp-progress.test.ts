import { describe, expect, jest, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { linesOf } from "../../core/file-lines";
import { LOG_DIR, logFileOf } from "../../core/log";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { storedCardVersionNow } from "../../test-data/card-version";
import type { ToolCall } from "../connector/tool-call";
import { buildServer } from "./mcp";
import { lifeServerOf, tool } from "./mcp-tool";

// `report` (`mcp-tool.ts`) relies on the SDK upgrading to SSE when a handler notifies; only 2026-07-28 exists.

const META = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "phone", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const SseFrame = z
  .object({
    method: z.string().optional(),
    params: z
      .object({
        message: z.string().optional(),
        progress: z.number().optional(),
      })
      .loose()
      .optional(),
    result: z
      .object({
        content: z.array(z.object({ text: z.string() })).min(1),
      })
      .loose()
      .optional(),
  })
  .loose();
const ProgressMessage = z
  .object({
    plan: z.array(z.string()).optional(),
    step: z.string().optional(),
  })
  .loose();
const AnswerBody = z.object({ done: z.unknown() }).loose();
const McpCallLine = z
  .object({
    kind: z.string().optional(),
    steps: z
      .array(z.object({ count: z.number().optional(), step: z.string() }))
      .optional(),
    tool: z.string().optional(),
  })
  .loose();

test("answer_request_for_owner streams its plan and steps on a progress token, and a repeat of the tap (its answer key) writes nothing", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const { id } = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    options: [
      { id: "yes", label: "Book Kit" },
      { id: "wait", label: "Wait" },
    ],
    question: "Book Kit?",
    title: "Boiler",
  });
  const listed = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(() =>
    Promise.resolve(
      agentQuestionsNow()
        .filter((d) => d.state === "open")
        .map((d) => ({
          about: [],
          asker: d.asker,
          at: d.at,
          cardVersion: storedCardVersionNow(d.id),
          clips: [],
          confirm: [],
          context: d.context,
          deadline: d.deadline,
          draft: null,
          goal: null,
          group: "agent question" as const,
          isWaitingOnOwner: true,
          kind: "agent question" as const,
          lifeLinks: [],
          likelyPeople: [],
          links: d.links,
          matter: null,
          notSent: null,
          onMatters: [],
          onSilence: d.onSilence,
          options: d.options.map((o) => ({ ...o, takes: o.takes ?? null })),
          pushId: "0".repeat(16),
          question: d.question,
          ref: d.id,
          ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
          said: null,
          since: null,
          subject: null,
          title: d.title,
        }))
    )
  );
  const handler = createMcpHandler(() => buildServer().mcp);
  const call = async (meta: object) => {
    const res = await handler.fetch(
      new Request("https://life.example.test/mcp", {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            _meta: { ...META, ...meta },
            arguments: {
              cardVersion: storedCardVersionNow(id),
              options: ["yes"],
              ref: id,
            },
            name: "answer_request_for_owner",
          },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-method": "tools/call",
          "mcp-name": "answer_request_for_owner",
          "mcp-protocol-version": "2026-07-28",
        },
        method: "POST",
      })
    );
    const body = await res.text();
    const rawEvents: unknown[] = body.startsWith("{")
      ? [JSON.parse(body)]
      : body
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l): unknown => JSON.parse(l.slice(5)));
    return rawEvents.map((e) => SseFrame.parse(e));
  };
  try {
    const events = await call({
      "life/answerKey": "tap-1",
      progressToken: "p1",
    });
    const progress = events.filter(
      (e) => e.method === "notifications/progress"
    );
    expect(progress.map((e) => e.params?.progress)).toEqual([1, 2]);
    const messages = progress.map((e) =>
      ProgressMessage.parse(JSON.parse(e.params?.message ?? "{}"))
    );
    expect(messages[0]?.plan).toEqual(["recorded"]);
    expect(messages.slice(1).map((m) => m.step)).toEqual(["recorded"]);
    const result = AnswerBody.parse(
      JSON.parse(events.at(-1)?.result?.content[0]?.text ?? "{}")
    );
    expect(result).toMatchObject({
      changed: { state: "answered" },
      kind: "agent question",
      send: null,
    });
    // The same tap again, with no token: one JSON body, the same answer line, nothing new written.
    const repeat = await call({ "life/answerKey": "tap-1" });
    expect(repeat).toHaveLength(1);
    expect(
      AnswerBody.parse(JSON.parse(repeat[0]?.result?.content[0]?.text ?? "{}"))
        .done
    ).toEqual(result.done);
    expect(agentQuestionsNow()[0]?.answer?.answerKey).toBe("tap-1");
  } finally {
    listed.mockRestore();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

test("the mcp.call line keeps a run of one step (a streamed answer's words) as one entry with its count", async () => {
  const server = lifeServerOf(
    "connector",
    new McpServer({ name: "test", version: "1" })
  );
  tool(server, {
    access: "read",
    input: z.object({}),
    name: "repeat",
    run: (_a, call) => {
      for (const step of [
        "recorded",
        "words",
        "words",
        "words",
        "confirmed",
      ] as const) {
        call.report({ step });
      }
      return Promise.resolve("ok");
    },
    says: "A made-up tool.",
  });
  await createMcpHandler(() => server.mcp).fetch(
    new Request("https://life.example.test/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { _meta: META, arguments: {}, name: "repeat" },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": "tools/call",
        "mcp-name": "repeat",
        "mcp-protocol-version": "2026-07-28",
      },
      method: "POST",
    })
  );
  const line = linesOf(join(LOG_DIR, logFileOf(clock().toISOString())))
    .map((l) => McpCallLine.parse(JSON.parse(l)))
    .findLast((l) => l.kind === "mcp.call" && l.tool === "repeat");
  expect((line?.steps ?? []).map((x) => [x.step, x.count])).toEqual([
    ["recorded", undefined],
    ["words", 3],
    ["confirmed", undefined],
  ]);
});

test("progress-step-closed: a step outside ProgressStep does not compile", () => {
  const steps: unknown[] = [];
  const call: Pick<ToolCall, "report"> = {
    report: (p) => {
      steps.push(p);
    },
  };
  // @ts-expect-error "plann" is no step: bun check fails here when the union stops being closed.
  call.report({ step: "plann" });
  expect(steps).toHaveLength(1);
});

describe("ask_life transport", () => {
  test("ask_life keeps a quiet stream alive without reporting a fictional step", async () => {
    const server = lifeServerOf(
      "connector",
      new McpServer({ name: "test", version: "1" })
    );
    tool(server, {
      access: "read",
      input: z.object({}),
      name: "ask_life",
      run: (_a: unknown, call: ToolCall): Promise<"ok"> => {
        call.report({ step: "thinking" });
        const quietMs = 6000;
        jest.advanceTimersByTime(quietMs);
        return Promise.resolve<"ok">("ok");
      },
      says: "A made-up tool.",
    });
    jest.useFakeTimers();
    try {
      const response = await createMcpHandler(() => server.mcp).fetch(
        new Request("https://life.example.test/mcp", {
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: { ...META, progressToken: "p" },
              arguments: {},
              name: "ask_life",
            },
          }),
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-method": "tools/call",
            "mcp-name": "ask_life",
            "mcp-protocol-version": "2026-07-28",
          },
          method: "POST",
        })
      );
      const events = (await response.text())
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((line): unknown => JSON.parse(line.slice("data:".length)));
      const totalFrames = 5;
      expect(events).toHaveLength(totalFrames);
      expect(events[0]).toMatchObject({
        params: { message: JSON.stringify({ step: "thinking" }) },
      });
      expect(events[1]).toStrictEqual({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken: "p", progress: 2 },
      });
      expect(events.at(-1)).toHaveProperty("result");
    } finally {
      jest.useRealTimers();
    }
  });

  test("answer_request_for_owner keeps a quiet stream alive without reporting a fictional step", async () => {
    const server = lifeServerOf(
      "connector",
      new McpServer({ name: "test", version: "1" })
    );
    tool(server, {
      access: "write",
      input: z.object({}),
      name: "answer_request_for_owner",
      run: (_a: unknown, call: ToolCall): Promise<"ok"> => {
        call.report({ plan: ["recorded", "confirmed"], limitSeconds: 60 });
        const quietMs = 6000;
        jest.advanceTimersByTime(quietMs);
        return Promise.resolve<"ok">("ok");
      },
      says: "A made-up tool.",
    });
    jest.useFakeTimers();
    try {
      const response = await createMcpHandler(() => server.mcp).fetch(
        new Request("https://life.example.test/mcp", {
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: { ...META, progressToken: "p-answer" },
              arguments: {},
              name: "answer_request_for_owner",
            },
          }),
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-method": "tools/call",
            "mcp-name": "answer_request_for_owner",
            "mcp-protocol-version": "2026-07-28",
          },
          method: "POST",
        })
      );
      const events = (await response.text())
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((line): unknown => JSON.parse(line.slice("data:".length)));
      const totalFrames = 5;
      expect(events).toHaveLength(totalFrames);
      expect(events[0]).toMatchObject({
        params: {
          message: JSON.stringify({
            plan: ["recorded", "confirmed"],
            limitSeconds: 60,
          }),
        },
      });
      expect(events[1]).toStrictEqual({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken: "p-answer", progress: 2 },
      });
      expect(events.at(-1)).toHaveProperty("result");
    } finally {
      jest.useRealTimers();
    }
  });
});
