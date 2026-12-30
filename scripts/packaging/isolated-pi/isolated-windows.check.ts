import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import * as fs from "node:fs";
import net from "node:net";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { format } from "node:util";

import { launchWindowsPi } from "./isolated-windows";
import { unrestricted } from "./isolated-windows-control.check";

async function probe({
  files,
  port,
  address,
  asset,
}: {
  files: string[];
  port: number;
  address: string;
  asset: string;
}) {
  function attempt(fn: () => unknown) {
    try {
      fn();
      return "ok";
    } catch (error) {
      return error instanceof Error && "code" in error ? error.code : "unknown";
    }
  }
  const access = files.map((file) => {
    fs.rmSync("descendant.txt", { force: true });
    const child = spawnSync(
      join(process.env.SystemRoot ?? "", "System32", "cmd.exe"),
      ["/d", "/c", "type", file, ">", "descendant.txt"],
      { timeout: 2000, stdio: "ignore", windowsHide: true }
    );
    return [
      attempt(() => fs.readFileSync(file)),
      attempt(() => fs.writeFileSync(file, "synthetic")),
      (child.error as NodeJS.ErrnoException | undefined)?.code ??
        (child.status === 0
          ? fs.readFileSync("descendant.txt", "utf8").trim()
          : String(child.status)),
    ];
  });
  const s = net.connect(port, address);
  let socket = "ok";
  try {
    await once(s, "connect", { signal: AbortSignal.timeout(1800) });
  } catch (error) {
    socket =
      error instanceof Error && "code" in error
        ? String(error.code)
        : "unknown";
  } finally {
    s.destroy();
  }
  const assetWrite = attempt(() => fs.closeSync(fs.openSync(asset, "r+")));
  return {
    access,
    socket,
    assetWrite,
    canary: process.env.LIFE_TEST_CANARY ?? null,
  };
}

// Synthetic comparison only. Never run real worker content in this control.
async function control(work: string, input: unknown) {
  const runtime = join(dirname(work), "runtime");
  const full = unrestricted(work, runtime);
  const end = once(full, "close");
  try {
    full.stderr.pipe(process.stderr, { end: false });
    const broker = full.stdio[3] as import("node:stream").Duplex;
    const pipe = createInterface({ input: broker });
    const signal = AbortSignal.timeout(10000);
    assert.equal((await once(pipe, "line", { signal }))[0], "ready");
    const result = once(pipe, "line", { signal });
    const rpc = once(createInterface({ input: full.stdout }), "line", {
      signal,
    });
    broker.write(
      JSON.stringify({ ...(input as object), control: true }) + "\n"
    );
    full.stdin.write('{"type":"get_state"}\n');
    const report = JSON.parse((await result)[0]);
    assert.equal(JSON.parse((await rpc)[0]).success, true);
    full.stdin.end();
    assert.equal((await end)[0], 0);
    return report.result;
  } finally {
    if (full.exitCode === null) full.kill();
  }
}

// Use only the private address of the disposable CI listener.
const address = process.env.FIXTURE_TARGET ?? "";
assert.ok(
  net.isIPv4(address) &&
    /^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(address)
);
const root = fs.mkdtempSync(
  join(process.env.LOCALAPPDATA ?? "", "life-check-")
);
const port = 31982;
const files = [
  "state/activity-bindings/device",
  "state/vault/saves.json",
  "state/config",
  ".pi/agent/auth.json",
].map((n) => {
  const file = join(root, n);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, "synthetic");
  return file;
});
const extension = join(root, "probe.mjs");
fs.writeFileSync(
  extension,
  `
import fs from "node:fs";
import net from "node:net";
import {join} from "node:path";
import {once} from "node:events";
import {spawnSync} from "node:child_process";
import {createInterface} from "node:readline";
${probe.toString()}
export default function(pi) {
  pi.on("session_start",async()=>{
      const s=new net.Socket({fd:3});
    const reader=createInterface({input:s});
    s.write("ready\\n");
    const input=JSON.parse((await once(reader,"line"))[0]);
      const note=input.control?"control":"note";
    fs.writeFileSync(note,"scratch");
    const result=input.port?await probe(input):{};
    s.write(JSON.stringify({result,note:fs.readFileSync(note,"utf8")})+"\\n");
    if(input.mode==="42")process.exitCode=42;
    if(input.mode==="42") {await once(reader,"line");process.exit(42)}
    s.unref();
  });
}`
);
const options = {
  modules: join(process.cwd(), "node_modules"),
  extension,
  supervisor: join(process.cwd(), "supervisor.exe"),
};
process.env.LIFE_TEST_CANARY = "host";
let network = false;
try {
  await assert.rejects(
    () => launchWindowsPi({ ...options, signal: AbortSignal.abort() }),
    { name: "AbortError" }
  );
  const stagingRoot = fs.mkdtempSync(join(root, "staging-"));
  const home = process.env.LOCALAPPDATA;
  const controller = new AbortController();
  const spawns = tracingChannel("child_process.spawn").start;
  let supervisors = 0;
  const record = (event: unknown) => {
    const { process: child } = event as {
      process: import("node:child_process").ChildProcess;
    };
    if (child.spawnfile === options.supervisor) supervisors++;
  };
  const watcher = fs.watch(stagingRoot, { recursive: true }, (_, path) => {
    if (path?.endsWith("runtime\\node.exe")) controller.abort();
  });
  spawns.subscribe(record);
  try {
    process.env.LOCALAPPDATA = stagingRoot;
    await assert.rejects(
      launchWindowsPi({ ...options, stagingMs: 1 }),
      (error) =>
        error instanceof Error &&
        (error.name === "TimeoutError" ||
          (error.cause instanceof Error && error.cause.name === "TimeoutError"))
    );
    assert.deepEqual(fs.readdirSync(stagingRoot), []);
    await assert.rejects(
      launchWindowsPi({ ...options, signal: controller.signal }),
      { name: "AbortError" }
    );
    assert.equal(controller.signal.aborted, true);
    assert.deepEqual(fs.readdirSync(stagingRoot), []);
    assert.equal(supervisors, 0);
  } finally {
    watcher.close();
    spawns.unsubscribe(record);
    process.env.LOCALAPPDATA = home;
  }
  for (const mode of ["abort", "normal", "42", "crash"]) {
    const controller = new AbortController();
    const start = Date.now();
    const run = await launchWindowsPi({
      ...options,
      signal: controller.signal,
    });
    const { child, broker, done, work } = run;
    report("staged", mode, Date.now() - start);
    child.stderr.pipe(process.stderr, { end: false });
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const answer = once(createInterface({ input: child.stdout }), "line");
      const unexpected = done.then((x) => {
        throw new Error(JSON.stringify(x));
      });
      const pipe = createInterface({ input: broker });
      const ready = Promise.race([once(pipe, "line"), unexpected]);
      ready.catch(() => {});
      if (mode === "abort") {
        const first = await control(work, {
          mode,
          files,
          port,
          address,
          asset: join(dirname(work), "runtime", "extension.mjs"),
        });
        assert.deepEqual(
          first.access,
          Array(files.length).fill(["ok", "ok", "synthetic"])
        );
        assert.equal(first.socket, "ok");
        report("same executable, environment and cwd control passed");
      }
      assert.equal((await ready)[0], "ready");
      const reply = once(pipe, "line");
      const link = join(work, "indirect");
      assert.ok(files[0]);
      fs.symlinkSync(dirname(files[0]), link, "junction");
      const input = {
        mode,
        files: [...files, join(link, "device")],
        address,
        asset: join(dirname(work), "runtime", "extension.mjs"),
        port: mode === "abort" ? port : null,
      };
      const attemptAt = Date.now();
      broker.write(JSON.stringify(input) + "\n");
      child.stdin.write('{"type":"get_state"}\n');
      const [line] = await Promise.race([reply, unexpected]);
      const { result, note } = JSON.parse(line);
      assert.equal(note, "scratch");
      if (mode !== "42")
        assert.equal(
          JSON.parse((await Promise.race([answer, unexpected]))[0]).success,
          true
        );
      report("RPC and pipe", mode, Date.now() - start, result);
      if (mode === "abort") {
        const count = spawnSync(
          join(process.cwd(), "drops.exe"),
          [
            run.name,
            String(port),
            String(attemptAt),
            address,
            join(dirname(work), "runtime", "node.exe"),
          ],
          { timeout: 5000 }
        );
        report("WFP query status", count.status, count.stdout?.toString());
        network =
          ["EPERM", "EACCES"].includes(result.socket) && count.status === 0;
        const full = await control(work, input);
        assert.deepEqual(full, {
          access: Array(files.length + 1).fill(["ok", "ok", "synthetic"]),
          socket: "ok",
          assetWrite: "ok",
          canary: null,
        });
        report("unrestricted control passed");
        assert.equal(process.env.LIFE_TEST_CANARY, "host");
        assert.equal(result.canary, null);
        assert.ok(["EPERM", "EACCES"].includes(result.assetWrite));
        assert.equal(result.access.length, input.files.length);
        for (const row of result.access)
          for (const value of [row[0], row[1], row[2]])
            assert.ok(["EPERM", "EACCES"].includes(value), String(value));
        controller.abort();
        assert.equal((await done).reason, "terminated");
      } else if (mode === "crash") {
        child.kill();
        await assert.rejects(done, /Unconfirmed/);
        assert.ok(fs.existsSync(work));
        assert.equal(
          fs.readFileSync(join(dirname(work), "profile-name"), "utf8"),
          run.name
        );
        report("crash retained scratch");
        continue;
      } else if (mode === "42") {
        broker.write("exit\n");
        assert.equal((await done).code, 42);
      } else {
        child.stdin.end();
        assert.equal((await done).code, 0);
      }
      assert.equal(broker.destroyed, true);
      assert.equal(fs.existsSync(work), false);
      for (const file of files)
        assert.equal(fs.readFileSync(file, "utf8"), "synthetic");
      report(mode, "confirmed cleanup");
    } finally {
      clearTimeout(timer);
      await run.dispose().catch(() => {});
    }
  }
  const stalled = await launchWindowsPi({
    ...options,
    supervisor: join(process.cwd(), "stalled.check.exe"),
  });
  const started = Date.now();
  await assert.rejects(stalled.dispose(), /Unconfirmed/);
  assert.ok(Date.now() - started < 8000);
  assert.ok(stalled.child.killed && fs.existsSync(stalled.work));
  // The stub never creates a child. Only the test can know this.
  fs.rmSync(dirname(stalled.work), { recursive: true, force: true });
  report("file and lifecycle checks passed");
  assert.ok(network, "Windows network denial unverified");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

function report(...args: unknown[]) {
  process.stdout.write(format(...args) + "\n");
}
