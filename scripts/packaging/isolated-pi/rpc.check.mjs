import assert from "node:assert/strict";
import { tracingChannel } from "node:diagnostics_channel";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Queue, Fiber } from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";

import { makePiRpcConnection } from "./packages/provider-pi/src/server/rpc.ts";
const assets = process.env.TEST_ASSETS;
const asset = (file) => pathToFileURL(join(assets, file)).href;
const win = process.platform === "win32";
const { launchWindowsPi } = await import(asset("windows.mjs"));
const { launchMacPi } = await import(asset("mac.mjs"));
const { bindTransport } = await import(asset("transport.mjs"));
const { selectionOf } = await import(asset("selection.mjs"));
const model = "amazon/nova-lite-v1";
const api = "openai-completions";
const cli = realpathSync(process.env.TEST_PI);
const data =
  'data: {"id":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"verified"},"finish_reason":null}]}\n\ndata: {"id":"test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const base = {
  command: "/missing/never-spawn",
  args: [],
  env: {},
  cwd: undefined,
};
const run = (program) =>
  Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.timeout("30 seconds")
    )
  );
for (const first of ["isolated", "ordinary"])
  test("concurrent Pi RPC, first " + first, { timeout: 40000 }, async (t) => {
    const work = mkdtempSync(join(tmpdir(), "ordinary-"));
    t.after(() => rmSync(work, { force: true, recursive: true }));
    const fullExtension = join(work, "fixture.mjs");
    writeFileSync(
      fullExtension,
      `
    import {builtinProviders} from "@earendil-works/pi-ai/providers/all";
    export default function(pi){
      const p=builtinProviders().find(x=>x.id==="openrouter");
      const fetch=async()=>new Response(${JSON.stringify(data)},{headers:{"content-type":"text/event-stream"}});
      pi.registerProvider({...p,streamSimple:(m,c,o)=>p.streamSimple(m,c,{...o,fetch}),stream:(m,c,o)=>p.stream(m,c,{...o,fetch})});
    }`
    );
    const spawns = tracingChannel("child_process.spawn").start;
    const times = new Map();
    const record = ({ process: child }) => {
      if (
        !win ||
        child.spawnfile !==
          join(process.env.SystemRoot, "System32", "icacls.exe")
      )
        times.set(child, performance.now());
    };
    spawns.subscribe(record);
    t.after(() => spawns.unsubscribe(record));
    let launches = 0,
      cleanup = 0,
      worker,
      revoked = false,
      calls = 0;
    const staging = Promise.withResolvers();
    const isolated = {
      async launch(signal) {
        launches++;
        staging.resolve();
        worker = win
          ? await launchWindowsPi({
              modules: join(assets, "node_modules"),
              supervisor: join(assets, "supervisor.exe"),
              extension: join(assets, "extension.mjs"),
              model,
              signal,
            })
          : launchMacPi({
              cli,
              extension: join(assets, "extension.mjs"),
              model,
              signal,
            });
        signal.addEventListener("abort", () => {
          revoked = true;
        });
        bindTransport(worker, {
          model,
          api,
          signal,
          dispatch: async function* () {
            assert.ok(!signal.aborted);
            calls++;
            yield Buffer.from(data);
          },
        });
        return worker;
      },
      cleanupFailed() {
        cleanup++;
      },
    };
    const full = {
      command: process.execPath,
      args: [
        cli,
        "--mode",
        "rpc",
        "--offline",
        "--no-session",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-themes",
        "--no-builtin-tools",
        "--extension",
        fullExtension,
        ...selectionOf(model),
      ],
      cwd: work,
      env: {
        ...(win
          ? {
              SystemRoot: process.env.SystemRoot,
              APPDATA: work,
              LOCALAPPDATA: work,
              USERPROFILE: work,
              TEMP: work,
              TMP: work,
            }
          : {}),
        HOME: work,
        TMPDIR: work,
        PI_OFFLINE: "1",
        PI_CODING_AGENT_DIR: work,
        NODE_DISABLE_COMPILE_CACHE: "1",
      },
    };
    const turn = Effect.fnUntraced(function* (connection) {
      yield* connection.request({ type: "prompt", message: "test" });
      while (true) {
        const row = yield* Queue.take(connection.events);
        if (row.type === "agent_end") {
          assert.equal(row.messages.at(-1).content[0]?.text, "verified");
          return;
        }
      }
    });
    const held = [];
    const started = Promise.withResolvers();
    const measure = Effect.fnUntraced(function* (opts, label) {
      if (label !== first) yield* Effect.promise(() => started.promise);
      const start = performance.now();
      const conn = yield* makePiRpcConnection({
        ...opts,
        hold: (pid) =>
          Effect.sync(() => {
            held.push(pid);
            if (!win || first !== "ordinary") started.resolve();
          }),
      });
      const state = yield* conn.request({ type: "get_state" });
      assert.equal(state.model.id, model);
      const ready = performance.now();
      const spawned = label === "isolated" ? times.get(worker.child) : start;
      assert.ok(spawned >= start);
      yield* turn(conn);
      const cold = performance.now();
      yield* turn(conn);
      if (win && first === "ordinary" && label === "ordinary") {
        const baseline = performance.now() - cold;
        started.resolve();
        yield* Effect.promise(() => staging.promise);
        const during = performance.now();
        yield* turn(conn);
        assert.equal(
          worker,
          undefined,
          "Full response must arrive during staging"
        );
        console.log(
          "ordinary baseline/during",
          baseline,
          performance.now() - during
        );
      }
      console.log(
        label,
        "setup/ready/cold/warm",
        Math.round(spawned - start),
        Math.round(ready - spawned),
        Math.round(cold - spawned),
        Math.round(performance.now() - cold)
      );
      return conn;
    });
    await run(
      Effect.gen(function* () {
        const pair = [
          measure({ ...base, isolated }, "isolated"),
          measure(full, "ordinary"),
        ];
        const results = yield* Effect.all(
          first === "isolated" ? pair : pair.reverse(),
          { concurrency: 2 }
        );
        const [a, b] = first === "isolated" ? results : results.reverse();
        assert.equal(new Set(held).size, 2);
        assert.equal(launches, 1);
        assert.equal(times.size, 2);
        assert.equal(
          [...times.keys()][0] === worker.child,
          first === "isolated"
        );
        assert.equal(calls, 2);
        yield* a.terminate;
        assert.ok(revoked);
        assert.ok(!existsSync(worker.work));
        yield* turn(b);
      })
    );
    assert.equal(cleanup, 0);
  });
test(
  "RPC teardown never falls through to a normal spawn",
  { timeout: 10000 },
  async () => {
    let spawns = 0;
    const spy = {
      spawn() {
        spawns++;
        throw Error("unexpected ordinary launch");
      },
    };
    for (const mode of [
      "throw",
      "reject",
      "cancel",
      "late",
      "pid",
      "hold",
      "signal",
      "exit",
      "failed",
      "release",
    ]) {
      let calls = 0,
        failures = 0,
        eof = false,
        aborted = false;
      const held = Promise.withResolvers(),
        pending = Promise.withResolvers(),
        exited = Promise.withResolvers();
      const staging = Promise.withResolvers();
      const isolated = {
        cleanupFailed() {
          failures++;
          throw Error("reporter failed");
        },
        launch(signal) {
          if (mode === "throw") throw Error("launch failure");
          if (mode === "reject") return Promise.reject(new Error("setup"));
          if (mode === "cancel") {
            held.resolve();
            return new Promise((_, reject) =>
              signal.addEventListener(
                "abort",
                () => {
                  aborted = true;
                  reject(signal.reason);
                },
                { once: true }
              )
            );
          }
          const stdin = new PassThrough(),
            stdout = new PassThrough(),
            stderr = new PassThrough();
          stdin.cork();

          const write = stdin.write.bind(stdin);
          stdin.write = (...args) => {
            pending.resolve();
            return write(...args);
          };
          const result = {
            child: {
              pid: mode === "pid" ? undefined : 123,
              stdin,
              stdout,
              stderr,
            },
            done: exited.promise,
            dispose() {
              calls++;
              aborted = signal.aborted;
              eof = stdin.writableEnded;
              stdin.destroy();
              stdout.destroy();
              stderr.destroy();
              if (["failed", "release"].includes(mode))
                exited.reject(Error("unconfirmed"));
              else
                exited.resolve({
                  code: mode === "exit" ? 42 : null,
                  reason: "terminated",
                });
              return exited.promise;
            },
          };
          if (mode !== "late") return result;
          held.resolve();
          return new Promise((resolve) =>
            signal.addEventListener(
              "abort",
              () => {
                setImmediate(() => resolve(result));
              },
              { once: true }
            )
          );
        },
      };
      const connect = makePiRpcConnection({
        ...base,
        isolated,
        hold: () =>
          Effect.gen(function* () {
            held.resolve();
            if (mode === "hold") yield* Effect.never;
          }),
      });
      await run(
        Effect.gen(function* () {
          if (["hold", "cancel", "late"].includes(mode)) {
            const fiber = yield* Effect.forkChild(Effect.scoped(connect));
            yield* Effect.promise(() => held.promise);
            yield* Fiber.interrupt(fiber);
            return;
          }
          if (["pid", "throw", "reject"].includes(mode)) {
            assert.ok(yield* Effect.isFailure(connect));
            return;
          }
          const c = yield* connect;
          yield* c.send({ type: "get_state" });
          yield* Effect.promise(() => pending.promise);
          if (mode === "release") return;
          yield* c.terminate;
          if (mode === "exit") assert.equal(yield* c.exited, 42);
          else assert.ok(yield* Effect.isFailure(c.exited));
        }).pipe(Effect.provideService(Spawner.ChildProcessSpawner, spy))
      );
      assert.equal(
        calls,
        ["throw", "reject", "cancel"].includes(mode) ? 0 : 1,
        mode
      );
      assert.equal(aborted, !["throw", "reject"].includes(mode), mode);
      assert.equal(eof, false, mode);
      assert.equal(
        failures,
        ["failed", "release"].includes(mode) ? 1 : 0,
        mode
      );
    }
    assert.equal(spawns, 0);
  }
);
