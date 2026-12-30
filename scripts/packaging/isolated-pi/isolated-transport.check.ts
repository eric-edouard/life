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
