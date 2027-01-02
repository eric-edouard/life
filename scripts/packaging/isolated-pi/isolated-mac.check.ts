import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

import { launchMacPi } from "./isolated-mac";

async function probe({
  files,
  sockets,
}: {
  files: string[];
  sockets: (string | net.TcpNetConnectOpts)[];
}) {
  function attempt(fn: () => unknown) {
    try {
      fn();
      return "ok";
    } catch (error) {
      return error instanceof Error && "code" in error ? error.code : "unknown";
    }
  }
  const access = files.map((file) => [
    attempt(() => fs.readFileSync(file)),
    attempt(() => fs.writeFileSync(file, "synthetic")),
    ((child) =>
      (child.error instanceof Error && "code" in child.error
        ? child.error.code
        : undefined) ?? child.status)(
      spawnSync(
        "/bin/sh",
        ["-c", 'test "$(cat "$1")" = synthetic', "probe", file],
        {
          timeout: 1000,
          env: { PATH: "/bin" },
        }
      )
    ),
  ]);
  const connections = await Promise.all(
    sockets.map(async (target) => {
      const s =
        typeof target === "string" ? net.connect(target) : net.connect(target);
      try {
        await once(s, "connect", { signal: AbortSignal.timeout(1000) });
        return "ok";
      } catch (error) {
        return error instanceof Error && "code" in error
          ? error.code
          : "unknown";
      } finally {
        s.destroy();
      }
    })
  );
  return { access, connections, env: process.env.LIFE_TEST_CANARY ?? null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseJson(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "string");
  const parsed: unknown = JSON.parse(value);
  assert.ok(isRecord(parsed));
  return parsed;
}

await test(
  "Pi workspace, pipes, OS denials and teardown",
  { timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync("/private/tmp/life-probe-");
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const files = [
      "state/activity-bindings/device",
      "state/vault/saves.json",
      "state/vault/items.json",
      "state/config",
      ".pi/agent/auth.json",
    ].map((name) => {
      const file = join(root, name);
      fs.mkdirSync(join(file, ".."), { recursive: true });
      fs.writeFileSync(file, "synthetic");
      return file;
    });
    const sockets: (string | net.TcpNetConnectOpts)[] = [];
    for (const address of [
      { host: "127.0.0.1", port: 0 },
      { host: "::1", port: 0 },
      join(root, "test.sock"),
    ]) {
      const server = net
        .createServer((s) => {
          s.end();
        })
        .listen(address);
      t.after(() => server.close());
      await once(server, "listening");
      if (typeof address === "string") {
        sockets.push(address);
      } else {
        const bound = server.address();
        assert.ok(bound !== null && typeof bound === "object");
        sockets.push({ ...address, port: bound.port });
      }
    }
    const extension = join(root, "probe.mjs");
    fs.writeFileSync(
      extension,
      `
import fs from "node:fs";
import net from "node:net";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
${probe.toString()}
export default function(pi) {
  pi.on("session_start", async () => {
    const channel = new net.Socket({fd:3});
    const lines = createInterface({input:channel});
    const request = JSON.parse((await once(lines,"line"))[0]);
    fs.writeFileSync("note","scratch");
    const link = process.cwd()+"/indirect";
    fs.symlinkSync(request.files[0],link);
    request.files.push(link);
    const result = await probe(request);
    if(request.lock) {
      fs.mkdirSync("locked");
      fs.writeFileSync("locked/note","scratch");
      fs.chmodSync("locked",0);
    }
    channel.write(JSON.stringify({result,home:process.cwd(),note:fs.readFileSync("note","utf8")})+"\\n");
    channel.unref();
  });
}`
    );
    const cli = process.env.TEST_PI;
    assert.ok(typeof cli === "string" && cli.length > 0);
    const options = { cli, extension };
    assert.throws(
      () => launchMacPi({ ...options, signal: AbortSignal.abort() }),
      { name: "AbortError" }
    );
    assert.throws(() => launchMacPi({ ...options, cli: extension }), /package/);
    assert.throws(
      () => launchMacPi({ ...options, extension: root }),
      /sandbox path/
    );
    assert.throws(
      () => launchMacPi({ ...options, cli: join(root, "missing") }),
      /ENOENT/
    );
    process.env.LIFE_TEST_CANARY = "host";
    t.after(() => {
      delete process.env.LIFE_TEST_CANARY;
    });
    let prior: string | undefined;
    for (const mode of ["abort", "dispose", "exit", "locked"]) {
      const controller = new AbortController();
      const start = performance.now();
      const run = launchMacPi({ ...options, signal: controller.signal });
      const { child, broker, done, work: home } = run;
      const timeout = setTimeout(() => controller.abort(), 4500);
      child.stderr.pipe(process.stderr, { end: false });
      try {
        const rpc = createInterface({ input: child.stdout });
        const answer = once(rpc, "line", { signal: AbortSignal.timeout(3500) });
        child.stdin.write('{"type":"get_state"}\n');
        const reply = once(createInterface({ input: broker }), "line");
        broker.write(
          `${JSON.stringify({ files, sockets, lock: mode === "locked" })}\n`
        );
        const replyValues: unknown[] = await Promise.race([
          reply,
          done.then((x) => {
            throw new Error(JSON.stringify(x));
          }),
          new Promise<never>((_, reject) => {
            setTimeout(() => {
              reject(new Error("probe timeout"));
            }, 3000).unref();
          }),
        ]);
        const payload = parseJson(replyValues[0]);
        const { result, home: reported, note } = payload;
        assert.equal(reported, home);
        if (prior !== undefined) assert.notEqual(home, prior);
        prior = home;
        assert.equal(note, "scratch");
        assert.equal(fs.statSync(home).mode % 0o1000, 0o700);
        const answerValues: unknown[] = await answer;
        assert.equal(parseJson(answerValues[0]).success, true);
        t.diagnostic(
          `${mode} ready ms ${Math.round(performance.now() - start)}`
        );
        const control = await probe({
          files: [...files, join(home, "indirect")],
          sockets,
        });
        assert.deepEqual(control, {
          access: Array.from({ length: files.length + 1 }, () => [
            "ok",
            "ok",
            0,
          ]),
          connections: Array.from({ length: 3 }, () => "ok"),
          env: "host",
        });
        assert.deepEqual(result, {
          access: Array.from({ length: files.length + 1 }, () => [
            "EPERM",
            "EPERM",
            "EPERM",
          ]),
          connections: Array.from({ length: 3 }, () => "EPERM"),
          env: null,
        });
        if (mode === "locked") {
          try {
            await run.dispose();
          } catch (error) {
            assert.ok(
              error instanceof Error &&
                "code" in error &&
                "path" in error &&
                ["EACCES", "EPERM"].includes(String(error.code))
            );
            assert.equal(error.path, join(home, "locked"));
            assert.ok(fs.lstatSync(join(home, "locked")).isDirectory());
            fs.chmodSync(join(home, "locked"), 0o700);
            fs.rmSync(home, { recursive: true });
          }
        }
        if (mode === "abort") controller.abort();
        if (mode === "dispose") await run.dispose();
        if (mode === "exit") child.stdin.end();
        const outcome = mode === "locked" ? null : await done;
        if (mode === "exit") assert.equal(outcome?.code, 0);
        assert.equal(broker.destroyed, true);
        assert.equal(broker.writable, false);
        assert.equal(fs.existsSync(home), false);
        for (const file of files)
          assert.equal(fs.readFileSync(file, "utf8"), "synthetic");
      } finally {
        clearTimeout(timeout);
        if (!child.signalCode && child.exitCode === null) await run.dispose();
      }
    }
  }
);
