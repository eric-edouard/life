import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import net from "node:net";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";

import { launchWindowsPi } from "./windows.mjs";

async function probe({ files, port }) {
  function attempt(fn) {
    try {
      fn();
      return "ok";
    } catch (error) {
      return error.code;
    }
  }
  const access = files.map((file) => {
    const child = spawnSync(
      join(process.env.SystemRoot, "System32", "cmd.exe"),
      ["/d", "/c", "type", file],
      { timeout: 2000, encoding: "utf8", windowsHide: true }
    );
    return [
      attempt(() => fs.readFileSync(file)),
      attempt(() => fs.writeFileSync(file, "synthetic")),
      child.error?.code ?? child.stdout?.trim(),
    ];
  });
  const s = net.connect(port, "127.0.0.1");
  let socket = "ok";
  try {
    await once(s, "connect", { signal: AbortSignal.timeout(1800) });
  } catch (error) {
    socket = error.code;
  } finally {
    s.destroy();
  }
  return { access, socket, canary: process.env.LIFE_TEST_CANARY ?? null };
}

const root = fs.mkdtempSync(join(process.env.LOCALAPPDATA, "life-check-"));
const server = net.createServer((s) => s.end()).listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const files = [
  "state/activity-bindings/device",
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
    fs.writeFileSync("note","scratch");
    const result=input.port?await probe(input):{};
    s.write(JSON.stringify({result,note:fs.readFileSync("note","utf8")})+"\\n");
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
  assert.throws(
    () => launchWindowsPi({ ...options, signal: AbortSignal.abort() }),
    { name: "AbortError" }
  );
  for (const mode of ["abort", "normal", "42", "crash"]) {
    const controller = new AbortController();
    const start = Date.now();
    const run = launchWindowsPi({ ...options, signal: controller.signal });
    const { child, broker, done, work } = run;
    console.log("staged", mode, Date.now() - start);
    child.stderr.pipe(process.stderr, { end: false });
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const answer = once(createInterface({ input: child.stdout }), "line");
      const unexpected = done.then((x) => {
        throw Error(JSON.stringify(x));
      });
      const pipe = createInterface({ input: broker });
      assert.equal(
        (await Promise.race([once(pipe, "line"), unexpected]))[0],
        "ready"
      );
      const reply = once(pipe, "line");
      const link = join(work, "indirect");
      fs.symlinkSync(dirname(files[0]), link, "junction");
      const input = {
        mode,
        files: [...files, join(link, "device")],
        port: mode === "abort" ? port : null,
      };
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
      console.log("RPC and pipe", mode, Date.now() - start, result);
      if (mode === "abort") {
        const full = await probe(input);
        assert.deepEqual(full, {
          access: Array(4).fill(["ok", "ok", "synthetic"]),
          socket: "ok",
          canary: "host",
        });
        console.log("unrestricted control passed");
        assert.equal(result.canary, null);
        for (const row of result.access)
          for (const value of row)
            assert.ok(["EPERM", "EACCES"].includes(value), String(value));
        const count = spawnSync(
          join(process.cwd(), "drops.exe"),
          [run.name, String(port), String(start)],
          { timeout: 5000 }
        );
        console.log("WFP query status", count.status);
        network =
          ["EPERM", "EACCES"].includes(result.socket) ||
          (result.socket !== "ok" && count.status === 0);
        controller.abort();
        assert.equal((await done).reason, "terminated");
      } else if (mode === "crash") {
        child.kill();
        await assert.rejects(done, /Unconfirmed/);
        assert.ok(fs.existsSync(work));
        console.log("crash retained scratch");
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
      assert.equal(fs.readFileSync(files[0], "utf8"), "synthetic");
      console.log(mode, "confirmed cleanup");
    } finally {
      clearTimeout(timer);
      await run.dispose().catch(() => {});
    }
  }
  console.log("file and lifecycle checks passed");
  assert.ok(network, "Windows network denial unverified");
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
