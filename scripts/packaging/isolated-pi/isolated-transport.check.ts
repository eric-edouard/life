import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Duplex, duplexPair } from "node:stream";
import { test } from "node:test";
import { format } from "node:util";

import { launchMacPi } from "./isolated-mac";
import { selectionOf } from "./isolated-selection";
import { bindTransport } from "./isolated-transport";
import { launchWindowsPi } from "./isolated-windows";
import { unrestricted } from "./isolated-windows-control.check";

const api = "openai-completions";
const model = "amazon/nova-lite-v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function event(delta: object, finish_reason: string | null = null) {
  return `data: ${JSON.stringify({
    id: "synthetic",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason }],
    ...(finish_reason !== null && {
      usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
    }),
  })}\n\n`;
}
async function* response(tool: boolean) {
  const s = tool
    ? event({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "test_1",
            type: "function",
            function: { name: "lookup", arguments: "{}" },
          },
        ],
      }) + event({}, "tool_calls")
    : event({ role: "assistant", content: "hello " }) +
      event({ content: "isolated" }) +
      event({}, "stop");
  const buffer = Buffer.from(`${s}data: [DONE]\n\n`);
  yield buffer.subarray(0, 11);
  yield buffer.subarray(11);
}

async function* revokeStream(signal: AbortSignal) {
  yield Buffer.from(event({ role: "assistant", content: "partial" }));
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  yield Buffer.from(event({ content: "late-reply" }));
}

async function exercise(
  run: {
    child: ChildProcessWithoutNullStreams;
    broker: Duplex;
    work: string;
    dispose: () => Promise<unknown>;
    done: Promise<unknown>;
  },
  controller: AbortController,
  started: number,
  label: string,
  mode: string,
  canary: string,
  secret: string
) {
  const { child } = run;
  let calls = 0;
  let output = "";
  const timer = setTimeout(
    () => controller.abort(),
    process.platform === "win32" ? 20000 : 4500
  );
  child.stderr.on("data", (b) => {
    output += b;
  });
  child.stdout.on("data", (b) => {
    output += b;
  });
  const reader = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  async function until(type: string): Promise<Record<string, unknown>> {
    for (;;) {
      const row = await reader.next();
      assert.ok(row.done !== true, "early exit");
      const message: unknown = JSON.parse(row.value);
      assert.ok(isRecord(message));
      if (message.type === type) return message;
    }
  }
  const bodies: Record<string, unknown>[] = [];
  bindTransport(run, {
    model,
    api,
    signal: controller.signal,
    dispatch(body, signal) {
      bodies.push(body);
      calls++;
      if (mode === "refuse") return null;
      if (mode === "revoke") return revokeStream(signal);
      if (readFileSync(canary, "utf8") !== secret)
        throw new Error("host fixture");
      return response(calls === 1 && mode === "success");
    },
  });
  try {
    const ask = (message: string) =>
      child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`);
    child.stdin.write('{"type":"get_state"}\n');
    const state = await until("response");
    assert.ok(isRecord(state.data) && isRecord(state.data.model));
    assert.equal(state.data.model.id, model);
    const ready = performance.now();
    ask(mode === "continuation" ? "approved checkpoint" : "private-first-run");
    if (mode === "revoke") {
      let update: Record<string, unknown> | undefined;
      do {
        const messageUpdate = await until("message_update");
        update = isRecord(messageUpdate.assistantMessageEvent)
          ? messageUpdate.assistantMessageEvent
          : undefined;
      } while (update?.type !== "text_delta");
      assert.equal(update.delta, "partial");
      assert.equal(controller.signal.aborted, false);
      controller.abort();
      await run.done;
      assert.equal(calls, 1);
      assert.ok(!output.includes("late-reply"));
    } else {
      const result = await until("agent_end");
      assert.ok(Array.isArray(result.messages));
      const last: unknown = result.messages.at(-1);
      assert.ok(isRecord(last));
      if (mode === "refuse") {
        assert.equal(last.stopReason, "error");
        assert.equal(calls, 1);
      } else {
        assert.ok(Array.isArray(last.content) && isRecord(last.content[0]));
        if (mode === "continuation") {
          assert.equal(calls, 1);
          assert.ok(JSON.stringify(bodies).includes("approved checkpoint"));
          assert.ok(!JSON.stringify(bodies).includes("private-first-run"));
          assert.equal(last.content[0].text, "hello isolated");
          return;
        }
        assert.equal(calls, 2, JSON.stringify(last).slice(-400));
        assert.ok(JSON.stringify(bodies[0]?.tools).includes('"name":"lookup"'));
        assert.ok(
          Array.isArray(bodies[1]?.messages) &&
            bodies[1].messages.some(
              (x: unknown) =>
                isRecord(x) &&
                x.role === "tool" &&
                JSON.stringify(x).includes("checkpoint")
            )
        );
        assert.equal(last.content[0].text, "hello isolated");
        assert.ok(isRecord(last.usage));
        assert.equal(last.usage.output, 10);
        const cold = performance.now();
        ask("continue");
        const followUp = await until("agent_end");
        assert.ok(Array.isArray(followUp.messages));
        const followUpLast: unknown = followUp.messages.at(-1);
        assert.ok(
          isRecord(followUpLast) &&
            Array.isArray(followUpLast.content) &&
            isRecord(followUpLast.content[0])
        );
        assert.equal(followUpLast.content[0].text, "hello isolated");
        assert.equal(calls, 3);
        report(
          label,
          "one launch, ready/cold/warm ms",
          Math.round(ready - started),
          Math.round(cold - started),
          Math.round(performance.now() - cold)
        );
      }
      for (const name of readdirSync(run.work, {
        recursive: true,
        withFileTypes: true,
      }))
        if (name.isFile())
          assert.ok(
            !readFileSync(join(name.parentPath, name.name)).includes(secret)
          );
    }
  } finally {
    clearTimeout(timer);
    assert.ok(
      !output.includes(secret) &&
        !JSON.stringify(child.spawnargs).includes(secret)
    );
  }
}

await test(
  "Pi provider and tool round trip",
  { timeout: 100000 },
  async (t) => {
    const selection = selectionOf(model);
    for (const invalid of [
      "--x/m",
      "a",
      "a/b/c",
      "x/y:high",
      "a/b c",
      'a/b"',
      "a/b\n",
      `a/${"b".repeat(255)}`,
      null,
    ])
      assert.throws(() => selectionOf(invalid));
    const root = mkdtempSync(join(tmpdir(), "pipe-check-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const extension = join(root, "fixture.mjs");
    writeFileSync(
      extension,
      `${readFileSync(
        new URL("extension.mjs", import.meta.url),
        "utf8"
      ).replace(
        "export default async function isolatedProvider",
        "async function isolatedProvider"
      )}
 export default async function(pi){
 if(process.env.LIFE_FIXTURE_KEY)throw new Error("unexpected key");
 await isolatedProvider(pi);
 pi.registerTool({name:"lookup",label:"lookup",description:"Read synthetic checkpoint",parameters:{type:"object",properties:{}},execute:async()=>({content:[{type:"text",text:"checkpoint"}],details:{}})});
 }`
    );
    const secret = randomUUID();
    process.env.LIFE_FIXTURE_KEY = secret;
    t.after(() => delete process.env.LIFE_FIXTURE_KEY);
    const canary = join(root, "credential");
    writeFileSync(canary, secret);
    const spawns = tracingChannel("child_process.spawn").start;
    const launches = new Map<unknown, number>();
    const record = (spawnEvent: unknown) => {
      if (!isRecord(spawnEvent) || !isRecord(spawnEvent.process)) return;
      const child = spawnEvent.process;
      if (
        process.platform !== "win32" ||
        child.spawnfile !==
          join(process.env.SystemRoot ?? "", "System32", "icacls.exe")
      )
        launches.set(child, performance.now());
    };
    spawns.subscribe(record);
    t.after(() => spawns.unsubscribe(record));
    for (const mode of ["success", "continuation", "refuse", "revoke"]) {
      const controller = new AbortController();
      const started = performance.now();
      const run =
        process.platform === "win32"
          ? await launchWindowsPi({
              modules: join(import.meta.dirname, "node_modules"),
              supervisor: join(import.meta.dirname, "supervisor.exe"),
              extension,
              model,
              signal: controller.signal,
            })
          : launchMacPi({
              cli: process.env.TEST_PI ?? "",
              extension,
              model,
              signal: controller.signal,
            });
      const launched = launches.get(run.child);
      assert.ok(launched !== undefined && launched >= started);
      try {
        const tasks = [
          exercise(
            run,
            controller,
            launched,
            "restricted",
            mode,
            canary,
            secret
          ),
        ];
        if (mode === "success" && process.platform === "win32") {
          report("Windows staging ms", Math.round(launched - started));
          const work = mkdtempSync(join(root, "full-"));

          const child = unrestricted(
            work,
            join(dirname(run.work), "runtime"),
            selection
          );
          const fullBroker = child.stdio[3];
          assert.ok(fullBroker instanceof Duplex);
          const done = once(child, "close");
          const full = {
            child,
            work,
            broker: fullBroker,
            done,
            dispose() {
              if (child.exitCode === null && !child.killed) child.kill();
              return done;
            },
          };
          const fullLaunched = launches.get(child);
          assert.ok(fullLaunched !== undefined);
          tasks.push(
            exercise(
              full,
              new AbortController(),
              fullLaunched,
              "unrestricted",
              mode,
              canary,
              secret
            ).finally(() => {
              void full.dispose();
            })
          );
        }
        const completed = await Promise.allSettled(tasks);
        for (const result of completed)
          if (result.status === "rejected") throw result.reason;
        assert.equal(launches.size, tasks.length);
        launches.clear();
      } finally {
        await run.dispose();
        assert.ok(!existsSync(run.work));
      }
    }
  }
);

await test(
  "private pipe rejects malformed or unauthorized frames and reaps on EOF",
  { timeout: 4000 },
  async () => {
    const body = {
      model,
      stream: true,
      messages: [{ role: "user", content: "fixture" }],
    };
    const line = (fields = {}, id = 1) =>
      `${JSON.stringify({ id, body: { ...body, ...fields } })}\n`;
    for (const input of [
      null,
      "{\n",
      Buffer.from([255, 10]),
      "a".repeat(8388609),
      line({ model: "other" }),
      line({ stream: false }),
      line({ messages: [] }),
      line({ provider: {} }),
      line({ plugins: [] }),
      line({ tools: [{ type: "web_search" }] }),
      line({ tool_choice: { type: "web_search" } }),
      line({ store: true }),
      line({ route: "fallback" }),
      line({ operation: "search" }),
      line({}, 2),
      line() + line(),
      line() + line({}, 2),
      "unsupported",
    ]) {
      const [broker, peer] = duplexPair();
      const controller = new AbortController();
      let calls = 0;
      const closed = Promise.withResolvers<void>();
      const run = {
        broker,
        dispose: () => {
          closed.resolve();
          return Promise.resolve();
        },
      };
      bindTransport(run, {
        model,
        api: input === "unsupported" ? "other" : api,
        signal: controller.signal,
        dispatch: async (_, signal) => {
          calls++;
          if (!signal.aborted) await once(signal, "abort");
          return null;
        },
      });
      peer.resume();
      if (input === null) peer.end();
      else if (input !== "unsupported") peer.write(input);
      await closed.promise;
      assert.equal(
        calls,
        typeof input === "string" && input.startsWith(line()) ? 1 : 0
      );
      assert.ok(broker.destroyed);
      peer.destroy();
    }
  }
);

function report(...args: unknown[]) {
  process.stdout.write(`${format(...args)}\n`);
}

function toolCallsEvent(
  calls: { id: string; name: string; arguments: string }[]
) {
  return (
    event({
      role: "assistant",
      tool_calls: calls.map((call, index) => ({
        index,
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    }) + event({}, "tool_calls")
  );
}

async function* sseFrom(payload: string) {
  const buffer = Buffer.from(`${payload}data: [DONE]\n\n`);
  yield buffer.subarray(0, 17);
  yield buffer.subarray(17);
}

await test(
  "Pi piped Life tools round trip, concurrency, error return and cancellation",
  { timeout: 100000 },
  async (t) => {
    const extension = join(import.meta.dirname, "extension.mjs");
    const secret = randomUUID();
    process.env.LIFE_FIXTURE_KEY = secret;
    t.after(() => delete process.env.LIFE_FIXTURE_KEY);
    const catalog = {
      tools: [
        {
          name: "mcp__life_connector__search",
          description: "Search scoped synthetic Life records",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "mcp__agent_service__read_context",
          description: "Read synthetic role context",
          inputSchema: {
            type: "object",
            properties: { topic: { type: "string" } },
            required: ["topic"],
          },
        },
      ],
    };

    const launch = (signal: AbortSignal) =>
      process.platform === "win32"
        ? launchWindowsPi({
            modules: join(import.meta.dirname, "node_modules"),
            supervisor: join(import.meta.dirname, "supervisor.exe"),
            extension,
            model,
            signal,
          })
        : Promise.resolve(
            launchMacPi({
              cli: process.env.TEST_PI ?? "",
              extension,
              model,
              signal,
            })
          );

    // 1. End-to-end piped tools: single startup list, serialized concurrent calls,
    // multi-part post-hook context, isError pre-hook refusal without retry, repeat prompt.
    {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        process.platform === "win32" ? 20000 : 10000
      );
      const run = await launch(controller.signal);
      let output = "";
      run.child.stderr.on("data", (b) => {
        output += b;
      });
      run.child.stdout.on("data", (b) => {
        output += b;
      });
      const reader = createInterface({ input: run.child.stdout })[
        Symbol.asyncIterator
      ]();
      const until = async (type: string): Promise<Record<string, unknown>> => {
        for (;;) {
          const row = await reader.next();
          assert.ok(row.done !== true, `early exit: ${output}`);
          const message: unknown = JSON.parse(row.value);
          assert.ok(isRecord(message));
          if (message.type === type) return message;
        }
      };
      const bodies: Record<string, unknown>[] = [];
      let listCalls = 0;
      let toolCalls = 0;
      let inFlight = 0;
      let maxInFlight = 0;
      const seenCalls: { name: string; arguments: Record<string, unknown> }[] =
        [];
      bindTransport(run, {
        model,
        api,
        signal: controller.signal,
        async tools(req) {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (req.operation === "list") {
              listCalls++;
              return catalog;
            }
            toolCalls++;
            seenCalls.push({ name: req.name, arguments: req.arguments });
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 25);
            });
            if (req.name === "mcp__agent_service__read_context") {
              return {
                content: [{ type: "text", text: "Blocked by pre-hook" }],
                isError: true,
              };
            }
            return {
              content: [
                {
                  type: "text",
                  text: `matched:${typeof req.arguments.query === "string" ? req.arguments.query : ""}`,
                },
                { type: "text", text: "additional post-hook context" },
              ],
            };
          } finally {
            inFlight--;
          }
        },
        dispatch(body) {
          bodies.push(body);
          if (bodies.length === 1) {
            return sseFrom(
              toolCallsEvent([
                {
                  id: "tc_1",
                  name: "mcp__life_connector__search",
                  arguments: JSON.stringify({ query: "passport" }),
                },
                {
                  id: "tc_2",
                  name: "mcp__agent_service__read_context",
                  arguments: JSON.stringify({ topic: "blocked" }),
                },
              ])
            );
          }
          if (bodies.length === 2) {
            return sseFrom(
              event({ role: "assistant", content: "scoped answer" }) +
                event({}, "stop")
            );
          }
          if (bodies.length === 3) {
            return sseFrom(
              toolCallsEvent([
                {
                  id: "tc_3",
                  name: "mcp__life_connector__search",
                  arguments: JSON.stringify({ query: "id-card" }),
                },
              ])
            );
          }
          return sseFrom(
            event({ role: "assistant", content: "second scoped answer" }) +
              event({}, "stop")
          );
        },
      });
      try {
        run.child.stdin.write('{"type":"get_state"}\n');
        const state = await until("response");
        assert.ok(isRecord(state.data) && isRecord(state.data.model));
        assert.equal(state.data.model.id, model);
        assert.equal(listCalls, 1);

        run.child.stdin.write(
          `${JSON.stringify({ type: "prompt", message: "find records" })}\n`
        );
        const firstEnd = await until("agent_end");
        assert.ok(Array.isArray(firstEnd.messages));
        const firstLast: unknown = firstEnd.messages.at(-1);
        assert.ok(
          isRecord(firstLast) &&
            Array.isArray(firstLast.content) &&
            isRecord(firstLast.content[0])
        );
        assert.equal(firstLast.content[0].text, "scoped answer");
        assert.equal(listCalls, 1);
        assert.equal(toolCalls, 2);
        assert.equal(maxInFlight, 1);
        assert.deepEqual(seenCalls, [
          {
            name: "mcp__life_connector__search",
            arguments: { query: "passport" },
          },
          {
            name: "mcp__agent_service__read_context",
            arguments: { topic: "blocked" },
          },
        ]);
        const declared = JSON.stringify(bodies[0]?.tools);
        assert.ok(declared.includes('"name":"mcp__life_connector__search"'));
        assert.ok(
          declared.includes('"name":"mcp__agent_service__read_context"')
        );
        const secondReq = JSON.stringify(bodies[1]?.messages);
        assert.ok(secondReq.includes("matched:passport"));
        assert.ok(secondReq.includes("additional post-hook context"));
        assert.ok(secondReq.includes("Blocked by pre-hook"));

        run.child.stdin.write(
          `${JSON.stringify({ type: "prompt", message: "check again" })}\n`
        );
        const secondEnd = await until("agent_end");
        assert.ok(Array.isArray(secondEnd.messages));
        const secondLast: unknown = secondEnd.messages.at(-1);
        assert.ok(
          isRecord(secondLast) &&
            Array.isArray(secondLast.content) &&
            isRecord(secondLast.content[0])
        );
        assert.equal(secondLast.content[0].text, "second scoped answer");
        assert.equal(listCalls, 1);
        assert.equal(toolCalls, 3);
        assert.ok(
          JSON.stringify(bodies[3]?.messages).includes("matched:id-card")
        );

        for (const name of readdirSync(run.work, {
          recursive: true,
          withFileTypes: true,
        }))
          if (name.isFile())
            assert.ok(
              !readFileSync(join(name.parentPath, name.name)).includes(secret)
            );
      } finally {
        clearTimeout(timer);
        assert.ok(
          !output.includes(secret) &&
            !JSON.stringify(run.child.spawnargs).includes(secret)
        );
        await run.dispose();
        assert.ok(!existsSync(run.work));
      }
    }

    // 2. Cancellation during an in-flight piped tool call aborts host signal and reaps worker.
    {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        process.platform === "win32" ? 20000 : 10000
      );
      const run = await launch(controller.signal);
      let toolStartedResolve: (() => void) | undefined;
      const toolStarted = new Promise<void>((resolve) => {
        toolStartedResolve = resolve;
      });
      let toolAborted = false;
      let dispatches = 0;
      let calls = 0;
      bindTransport(run, {
        model,
        api,
        signal: controller.signal,
        async tools(req, signal) {
          if (req.operation === "list") return catalog;
          calls++;
          toolStartedResolve?.();
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              toolAborted = true;
              resolve();
              return;
            }
            signal.addEventListener(
              "abort",
              () => {
                toolAborted = true;
                resolve();
              },
              { once: true }
            );
          });
          return {
            content: [{ type: "text", text: "late-tool-result" }],
          };
        },
        dispatch() {
          dispatches++;
          return sseFrom(
            toolCallsEvent([
              {
                id: "tc_cancel",
                name: "mcp__life_connector__search",
                arguments: JSON.stringify({ query: "slow" }),
              },
            ])
          );
        },
      });
      try {
        run.child.stdin.write(
          `${JSON.stringify({ type: "prompt", message: "run slow tool" })}\n`
        );
        await toolStarted;
        assert.equal(controller.signal.aborted, false);
        controller.abort();
        await run.done;
        assert.equal(toolAborted, true);
        assert.equal(calls, 1);
        assert.equal(dispatches, 1);
      } finally {
        clearTimeout(timer);
        await run.dispose();
        assert.ok(!existsSync(run.work));
      }
    }
  }
);

await test(
  "private pipe validates tool protocol, bounds, ordering and host errors",
  { timeout: 6000 },
  async () => {
    const sampleTool = {
      name: "mcp__life_connector__search",
      description: "Search",
      inputSchema: { type: "object", properties: {} },
    };
    const chatBody = {
      model,
      stream: true,
      messages: [{ role: "user", content: "fixture" }],
    };

    // Init omits tools when callback absent, includes tools:true when supplied.
    for (const withTools of [false, true]) {
      const [broker, peer] = duplexPair();
      const controller = new AbortController();
      bindTransport(
        { broker, dispose: () => Promise.resolve() },
        {
          model,
          api,
          signal: controller.signal,
          dispatch: () => null,
          ...(withTools
            ? { tools: () => Promise.resolve({ tools: [sampleTool] }) }
            : {}),
        }
      );
      const reader = createInterface({ input: peer })[Symbol.asyncIterator]();
      const first = await reader.next();
      assert.equal(first.done, false);
      const init: unknown = JSON.parse(first.value);
      assert.ok(isRecord(init));
      assert.equal(init.tools, withTools ? true : undefined);
      controller.abort();
      peer.destroy();
    }

    // Allows > 64 KiB (< 2 MiB) list catalog and tool response while rejecting > 2 MiB.
    {
      const [broker, peer] = duplexPair();
      const controller = new AbortController();
      const bigDescription = "d".repeat(100 * 1024);
      const bigResult = "r".repeat(100 * 1024);
      bindTransport(
        { broker, dispose: () => Promise.resolve() },
        {
          model,
          api,
          signal: controller.signal,
          dispatch: () => null,
          tools: (req) => {
            if (req.operation === "list") {
              return Promise.resolve({
                tools: [{ ...sampleTool, description: bigDescription }],
              });
            }
            return Promise.resolve({
              content: [{ type: "text", text: bigResult }],
            });
          },
        }
      );
      const reader = createInterface({ input: peer })[Symbol.asyncIterator]();
      await reader.next(); // init
      peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
      const listLine = await reader.next();
      assert.equal(listLine.done, false);
      assert.ok(Buffer.byteLength(listLine.value) > 65536);
      const listFrame: unknown = JSON.parse(listLine.value);
      assert.ok(isRecord(listFrame) && Array.isArray(listFrame.tools));
      peer.write(
        `${JSON.stringify({
          id: 2,
          operation: "call",
          name: sampleTool.name,
          arguments: {},
        })}\n`
      );
      const callLine = await reader.next();
      assert.equal(callLine.done, false);
      assert.ok(Buffer.byteLength(callLine.value) > 65536);
      const callFrame: unknown = JSON.parse(callLine.value);
      assert.ok(isRecord(callFrame) && Array.isArray(callFrame.content));
      controller.abort();
      peer.destroy();
    }

    // Protocol violations and invalid/oversized host replies retire the worker.
    const cases: {
      name: string;
      withTools: boolean;
      toolsReply?: (
        req:
          | { operation: "list" }
          | {
              operation: "call";
              name: string;
              arguments: Record<string, unknown>;
            },
        signal: AbortSignal
      ) => Promise<unknown>;
      send: (
        peer: Duplex,
        readLine: () => Promise<string>
      ) => Promise<void> | void;
      expectedCalls?: number;
    }[] = [
      {
        name: "list without tools callback",
        withTools: false,
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
        },
        expectedCalls: 0,
      },
      {
        name: "call without tools callback",
        withTools: false,
        send: (peer) => {
          peer.write(
            `${JSON.stringify({
              id: 1,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 0,
      },
      {
        name: "chat before startup list",
        withTools: true,
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, body: chatBody })}\n`);
        },
        expectedCalls: 0,
      },
      {
        name: "call before startup list",
        withTools: true,
        send: (peer) => {
          peer.write(
            `${JSON.stringify({
              id: 1,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 0,
      },
      {
        name: "second list rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(`${JSON.stringify({ id: 2, operation: "list" })}\n`);
        },
        expectedCalls: 1,
      },
      {
        name: "unlisted tool rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: "mcp__life_connector__other",
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 1,
      },
      {
        name: "non-canonical tool name rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: "Bash",
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 1,
      },
      {
        name: "array arguments rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: [],
            })}\n`
          );
        },
        expectedCalls: 1,
      },
      {
        name: "extra key on list rejected",
        withTools: true,
        send: (peer) => {
          peer.write(
            `${JSON.stringify({ id: 1, operation: "list", extra: true })}\n`
          );
        },
        expectedCalls: 0,
      },
      {
        name: "extra key on call rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
              extra: 1,
            })}\n`
          );
        },
        expectedCalls: 1,
      },
      {
        name: "unknown operation rejected",
        withTools: true,
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "delete" })}\n`);
        },
        expectedCalls: 0,
      },
      {
        name: "overlapping call rejected",
        withTools: true,
        toolsReply: async (req, signal) => {
          if (req.operation === "list") return { tools: [sampleTool] };
          if (!signal.aborted) await once(signal, "abort");
          return { content: [] };
        },
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          const c1 = JSON.stringify({
            id: 2,
            operation: "call",
            name: sampleTool.name,
            arguments: {},
          });
          const c2 = JSON.stringify({
            id: 3,
            operation: "call",
            name: sampleTool.name,
            arguments: {},
          });
          peer.write(`${c1}\n${c2}\n`);
        },
        expectedCalls: 2,
      },
      {
        name: "overlapping chat during call rejected",
        withTools: true,
        toolsReply: async (req, signal) => {
          if (req.operation === "list") return { tools: [sampleTool] };
          if (!signal.aborted) await once(signal, "abort");
          return { content: [] };
        },
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          const c1 = JSON.stringify({
            id: 2,
            operation: "call",
            name: sampleTool.name,
            arguments: {},
          });
          const c2 = JSON.stringify({ id: 3, body: chatBody });
          peer.write(`${c1}\n${c2}\n`);
        },
        expectedCalls: 2,
      },
      {
        name: "oversized incoming call rejected",
        withTools: true,
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: { data: "x".repeat(2 * 1024 * 1024) },
            })}\n`
          );
        },
        expectedCalls: 1,
      },
      {
        name: "oversized host list response rejected",
        withTools: true,
        toolsReply: () =>
          Promise.resolve({
            tools: [
              { ...sampleTool, description: "x".repeat(2 * 1024 * 1024 + 1) },
            ],
          }),
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
        },
        expectedCalls: 1,
      },
      {
        name: "oversized host call response rejected",
        withTools: true,
        toolsReply: (req) =>
          Promise.resolve(
            req.operation === "list"
              ? { tools: [sampleTool] }
              : {
                  content: [
                    { type: "text", text: "x".repeat(2 * 1024 * 1024 + 1) },
                  ],
                }
          ),
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 2,
      },
      {
        name: "non-canonical tool in host list rejected",
        withTools: true,
        toolsReply: () =>
          Promise.resolve({
            tools: [{ ...sampleTool, name: "Bash" }],
          }),
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
        },
        expectedCalls: 1,
      },
      {
        name: "duplicate tool in host list rejected",
        withTools: true,
        toolsReply: () =>
          Promise.resolve({
            tools: [sampleTool, sampleTool],
          }),
        send: (peer) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
        },
        expectedCalls: 1,
      },
      {
        name: "non-text content in host call response rejected",
        withTools: true,
        toolsReply: (req) =>
          Promise.resolve(
            req.operation === "list"
              ? { tools: [sampleTool] }
              : { content: [{ type: "image", data: "abc" }] }
          ),
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 2,
      },
      {
        name: "host tools error retires worker",
        withTools: true,
        toolsReply: (req) =>
          req.operation === "list"
            ? Promise.resolve({ tools: [sampleTool] })
            : Promise.reject(new Error("grant revoked")),
        send: async (peer, readLine) => {
          peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
          await readLine();
          peer.write(
            `${JSON.stringify({
              id: 2,
              operation: "call",
              name: sampleTool.name,
              arguments: {},
            })}\n`
          );
        },
        expectedCalls: 2,
      },
    ];

    for (const c of cases) {
      const [broker, peer] = duplexPair();
      const controller = new AbortController();
      let calls = 0;
      const closed = Promise.withResolvers<void>();
      bindTransport(
        {
          broker,
          dispose: () => {
            closed.resolve();
            return Promise.resolve();
          },
        },
        {
          model,
          api,
          signal: controller.signal,
          dispatch: () => null,
          ...(c.withTools
            ? {
                tools: (req, signal) => {
                  calls++;
                  if (c.toolsReply) return c.toolsReply(req, signal);
                  if (req.operation === "list")
                    return Promise.resolve({ tools: [sampleTool] });
                  return Promise.resolve({
                    content: [{ type: "text", text: "ok" }],
                  });
                },
              }
            : {}),
        }
      );
      const reader = createInterface({ input: peer })[Symbol.asyncIterator]();
      const readLine = async () => {
        const next = await reader.next();
        assert.equal(next.done, false, c.name);
        return next.value;
      };
      await readLine(); // init
      await c.send(peer, readLine);
      await closed.promise;
      if (c.expectedCalls !== undefined)
        assert.equal(calls, c.expectedCalls, c.name);
      assert.ok(broker.destroyed, c.name);
      peer.destroy();
    }

    // Worker EOF during in-flight tool call aborts host signal and disposes.
    {
      const [broker, peer] = duplexPair();
      const controller = new AbortController();
      const closed = Promise.withResolvers<void>();
      const inCall = Promise.withResolvers<void>();
      const aborted = Promise.withResolvers<void>();
      bindTransport(
        {
          broker,
          dispose: () => {
            closed.resolve();
            return Promise.resolve();
          },
        },
        {
          model,
          api,
          signal: controller.signal,
          dispatch: () => null,
          tools: async (req, signal) => {
            if (req.operation === "list") return { tools: [sampleTool] };
            inCall.resolve();
            if (!signal.aborted) await once(signal, "abort");
            aborted.resolve();
            return { content: [] };
          },
        }
      );
      const reader = createInterface({ input: peer })[Symbol.asyncIterator]();
      await reader.next(); // init
      peer.write(`${JSON.stringify({ id: 1, operation: "list" })}\n`);
      await reader.next(); // list reply
      peer.write(
        `${JSON.stringify({
          id: 2,
          operation: "call",
          name: sampleTool.name,
          arguments: {},
        })}\n`
      );
      await inCall.promise;
      peer.end();
      await Promise.all([closed.promise, aborted.promise]);
      assert.ok(broker.destroyed);
      peer.destroy();
    }
  }
);
