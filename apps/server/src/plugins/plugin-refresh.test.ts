import { afterAll, afterEach, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { z } from "zod";

import { takeOwned, releasePath } from "../core/lock";
import { LIFE_STATE_DIR, TEST_SHARES_COPY } from "../core/paths";
import { sourceByName } from "../memory/units/sources";
import { payments, paymentsBackendName } from "../payments/backend";
import { EntityRefKindSchema } from "../wire/plugin-annotation";
import { PluginManifest } from "./contract";
import { parsePillUpdate } from "./host-rpc";
import {
  closePlugins,
  loadPlugins,
  reconcilePlugins,
  readPluginPillBlocks,
  registeredPluginTools,
  registeredPluginActions,
  notifyPluginEvent,
} from "./loader";
import {
  registerPendingPluginAction,
  settlePluginAction,
} from "./plugin-actions";
import { createSubprocessPlugin } from "./plugin-process";
import { setPluginSecret, unsetPluginSecret } from "./plugin-secrets";
import { writePluginSetting } from "./plugin-settings";
import {
  installPluginFromDir,
  removeInstalledPlugin,
  setPluginEnabled,
  setPluginPendingApproval,
  settlePluginApproval,
} from "./plugin-state";

const dir = join(LIFE_STATE_DIR, "plugins");
const root = mkdtempSync(join(tmpdir(), "plugin-refresh-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const logFile = join(root, "calls");
const fields = [{ key: "color", label: "Color", type: "string" as const }];
function fixture(id = "probe", version = "one", delay = 0) {
  const folder = join(root, id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify({
      id,
      name: id,
      capabilities: ["actions", "events", "payments", "source", "tools"],
      command: ["bun", "server.mjs"],
      settings: fields,
      permissions: { secrets: ["PROBE_TEST_KEY"] },
      events: ["day.closed"],
    })
  );
  writeFileSync(
    join(folder, "server.mjs"),
    `
 import {createInterface} from "node:readline";
 import {appendFileSync} from "node:fs";
 const log=word=>appendFileSync(${JSON.stringify(logFile)},word+"\\n");
 const id=process.env.LIFE_PLUGIN_ID;
 const integration={privacy:"Local.",requirements:[],value:{ask:"a",answer:"b"}};
 const meta={name:"echo",description:"Echo"};
 let color;
 createInterface({input:process.stdin}).on("line",async line=>{
 const req=JSON.parse(line);
 const reply=result=>console.log(JSON.stringify({id:req.id,result}));
 if(req.method==="initialize"){
 log(id+" started");
 color=req.params.settings.color;
 await new Promise(resolve=>setTimeout(resolve,${delay}));
 return reply({id,name:id,tools:[meta],...(id==="other"?{}:{actions:[{...meta,name:"act"}],payments:{integration},source:{kind:"chat",label:id,integration,holding:null}})});
 }
 log(id+" "+req.method);
 if(req.params?.args?.crash) process.exit(1);
 if(req.params?.args?.slow) await new Promise(resolve=>setTimeout(resolve,300));
 if(req.method==="payments.readSync")return reply({error:null,okAt:null});
 if(req.method==="actions.propose")return reply({title:"Act",summary:"Act",payload:{}});
 reply({pid:process.pid,color,version:${JSON.stringify(version)},key:process.env.PROBE_TEST_KEY});
 });
 `
  );
  return folder;
}
const tool = (id = "probe") =>
  registeredPluginTools().find((t) => t.pluginId === id);
const lines = () =>
  existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n") : [];
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error("plugin did not start");
}
function elsewhere(code: string) {
  const result = Bun.spawnSync(
    [process.execPath, "-e", `import * as p from "./plugin-state.ts";${code}`],
    {
      cwd: import.meta.dir,
      env: { ...process.env, [TEST_SHARES_COPY]: "1" },
      timeout: 5000,
    }
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}
afterEach(() => {
  closePlugins();
  for (const id of ["probe", "other", "second"])
    removeInstalledPlugin(id, { purgeData: true });
  rmSync(logFile, { force: true });
});

test("command only, with day reads and events but no day annotation or unused capability", () => {
  const manifest = {
    id: "probe",
    name: "Probe",
    capabilities: ["events"],
    command: ["bun"],
    events: ["day.closed"],
    permissions: { memoryRead: ["day"] },
  };
  expect(PluginManifest.safeParse(manifest).success).toBe(true);
  for (const invalid of [
    { ...manifest, command: undefined, entry: "index.js" },
    { ...manifest, entry: "index.js" },
    { ...manifest, capabilities: ["todoList"] },
  ])
    expect(PluginManifest.safeParse(invalid).success).toBe(false);
  expect(EntityRefKindSchema.safeParse("day").success).toBe(false);
});

test("another process revokes the very next host and search worker calls before refresh", async () => {
  installPluginFromDir(fixture());
  await loadPlugins();
  const worker = new Worker(
    new URL("../test-data/plugin-worker.ts", import.meta.url)
  );
  function ask(probe: string) {
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("worker probe timed out")),
        5000
      );
      const receive = (message: { probe?: string; result?: unknown }) => {
        if (message.probe !== probe) return;
        clearTimeout(timer);
        worker.off("message", receive);
        resolve(message.result);
      };
      worker.on("message", receive);
      worker.postMessage({ id: 1, isRunningMatters: true, probe }, []);
    });
  }
  try {
    await until(() => lines().length === 2);
    await Bun.sleep(80);
    expect(await ask("calls")).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    const before = lines();
    const oldTool = tool();
    const oldAction = registeredPluginActions()[0];
    const oldBank = payments();
    elsewhere('await p.setPluginEnabled("probe",false)');
    expect(await ask("calls")).toEqual("unregistered");
    await expect(oldTool?.run({})).rejects.toThrow();
    await expect(oldAction?.propose({})).rejects.toThrow();
    await expect(oldBank?.readSync()).rejects.toThrow();
    expect(() => sourceByName("probe")?.holding?.()).toThrow();
    await notifyPluginEvent({
      at: "2026-01-01T00:00:00Z",
      entityId: "a",
      type: "day.closed",
    });
    expect(lines()).toEqual(before);
    await Bun.sleep(3300);
    expect(await ask("loaded")).toEqual([]);
    expect([
      tool(),
      sourceByName("probe"),
      payments(),
      registeredPluginActions()[0],
    ]).toEqual([undefined, undefined, undefined, undefined]);
    elsewhere('await p.setPluginEnabled("probe",true)');
    await until(() => lines().length === before.length + 2);
    await Bun.sleep(80);
    expect(await ask("calls")).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(await tool()?.run({})).toMatchObject({ version: "one" });
    await ask("close");
  } finally {
    await worker.terminate();
  }
}, 16000);

test("approval, setting, secret and replacement reload only that plugin", async () => {
  const src = fixture();
  const first = installPluginFromDir(src, { enabled: false });
  installPluginFromDir(fixture("other"));
  setPluginPendingApproval("probe", "first", "now", dir, first.installId);
  await loadPlugins();
  const other = await tool("other")?.run({});
  expect(tool()).toBeUndefined();
  await settlePluginApproval("first", ["allow"]);
  await reconcilePlugins();
  expect(await tool()?.run({})).toMatchObject({ version: "one" });
  writePluginSetting("probe", fields, "color", "green");
  await reconcilePlugins();
  expect(await tool()?.run({})).toMatchObject({ color: "green" });
  setPluginSecret("probe", "PROBE_TEST_KEY", "sample");
  await reconcilePlugins();
  expect(await tool()?.run({})).toMatchObject({ key: "sample" });
  unsetPluginSecret("probe", "PROBE_TEST_KEY");
  await reconcilePlugins();
  expect(await tool()?.run({})).not.toHaveProperty("key");
  const old = tool();
  await registerPendingPluginAction("a", {
    actionName: "act",
    installId: first.installId,
    payload: {},
    pluginId: "probe",
    requestedAt: "now",
  });
  fixture("probe", "two");
  elsewhere(`p.installPluginFromDir(${JSON.stringify(src)},{force:true})`);
  await expect(old?.run({})).rejects.toThrow();
  await reconcilePlugins();
  expect(await tool()?.run({})).toMatchObject({ version: "two" });
  expect(await tool("other")?.run({})).toEqual(other);
  expect(await settlePluginAction("a", ["allow"])).toBeNull();
  expect(() =>
    setPluginPendingApproval("probe", "old", "now", dir, first.installId)
  ).toThrow();
  expect(await settlePluginApproval("old", ["allow"])).toBeNull();
});

test("replacement during initialize, pending approval and late response cannot cross installs", async () => {
  const src = fixture("probe", "old", 350);
  installPluginFromDir(src);
  const loading = loadPlugins();
  await until(() => lines().length === 1);
  fixture("probe", "new");
  elsewhere(`p.installPluginFromDir(${JSON.stringify(src)},{force:true})`);
  expect((await loading).loaded).toEqual([]);
  await reconcilePlugins();
  const pending = tool()?.run({ slow: true });
  await until(() => lines().includes("probe tools.call"));
  await setPluginEnabled("probe", false);
  await expect(pending).rejects.toThrow();
  const waiting = installPluginFromDir(src, { enabled: false, force: true });
  setPluginPendingApproval("probe", "wait", "now", dir, waiting.installId);
  installPluginFromDir(src, { enabled: false, force: true });
  expect(await settlePluginApproval("wait", ["allow"])).toBeNull();
  expect((await reconcilePlugins()).loaded).toEqual([]);
});

test.each(["probe", "second"])(
  "two providers block reads until %s is disabled",
  async (id) => {
    const other = id === "probe" ? "second" : "probe";
    installPluginFromDir(fixture(id));
    await loadPlugins();
    expect(paymentsBackendName()).toBe(id);
    installPluginFromDir(fixture(other));
    await reconcilePlugins();
    expect(payments()).toBeUndefined();
    await setPluginEnabled(id, false);
    await reconcilePlugins();
    expect(paymentsBackendName()).toBe(other);
  }
);

test.each(["disable", "replace"])(
  "no respawn after crash and %s",
  async (change) => {
    const src = fixture();
    installPluginFromDir(src);
    await loadPlugins();
    const old = tool();
    await expect(old?.run({ crash: true })).rejects.toThrow();
    if (change === "disable") await setPluginEnabled("probe", false);
    else installPluginFromDir(src, { force: true });
    await Bun.sleep(550);
    await expect(old?.run({})).rejects.toThrow();
    expect(lines().filter((l) => l.endsWith("started"))).toHaveLength(1);
  }
);

test("failed start is reported once per change and corrupt state closes the child", async () => {
  const src = fixture();
  writeFileSync(join(src, "server.mjs"), "process.exit(1)");
  installPluginFromDir(src);
  expect((await loadPlugins()).skipped).toHaveLength(1);
  expect((await reconcilePlugins()).skipped).toHaveLength(0);
  installPluginFromDir(fixture(), { force: true });
  await reconcilePlugins();
  const statePath = join(dir, "state.json");
  const saved = readFileSync(statePath);
  try {
    writeFileSync(statePath, "{");
    expect(tool()).toBeUndefined();
  } finally {
    writeFileSync(statePath, saved);
  }
  await reconcilePlugins();
  expect(await tool()?.run({})).toMatchObject({ version: "one" });
});

test("a folder placed by hand never runs until enabled, and removal revokes its cached handles", async () => {
  await loadPlugins();
  cpSync(fixture(), join(dir, "probe"), { recursive: true });
  expect((await reconcilePlugins()).loaded).toEqual([]);
  closePlugins();
  // Even after a fresh startup, an unapproved folder stays off until explicitly enabled.
  expect((await loadPlugins()).loaded).toEqual([]);
  await setPluginEnabled("probe", true);
  expect((await reconcilePlugins()).loaded).toEqual(["probe"]);
  const old = tool();
  expect(registeredPluginActions()).toHaveLength(1);
  expect(await old?.run({})).toMatchObject({ version: "one" });
  removeInstalledPlugin("probe");
  await expect(old?.run({})).rejects.toThrow();
});

test("missing installation ids cannot authorize replacement code", async () => {
  cpSync(fixture(), join(dir, "probe"), { recursive: true });
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({
      disabled: ["probe"],
      pendingApproval: { probe: { requestId: "old", requestedAt: "now" } },
    })
  );
  await expect(
    Promise.resolve().then(() => settlePluginApproval("old", ["allow"]))
  ).rejects.toThrow(/installation/);
  expect(await settlePluginApproval("old", ["allow"])).toBeNull();
  writeFileSync(
    join(dir, "pending-actions.json"),
    JSON.stringify({
      old: {
        pluginId: "probe",
        actionName: "act",
        payload: {},
        requestedAt: "now",
      },
    })
  );
  await expect(settlePluginAction("old", ["allow"])).rejects.toThrow(
    /installation/
  );
  expect(await settlePluginAction("old", ["allow"])).toBeNull();
  await loadPlugins();
  expect(tool()).toBeUndefined();
  await setPluginEnabled("probe", true);
  await reconcilePlugins();
  expect(registeredPluginActions()[0]?.installId).toBeString();
});
for (const stop of ["revocation", "stdout closing", "host exit"])
  test(`${stop} ends a child and descendant ignoring termination`, async () => {
    const src = fixture();
    const file = join(src, "server.mjs");
    writeFileSync(
      file,
      [
        'process.on("SIGTERM",()=>{});',
        'let closeStdout=async()=>{(await import("node:fs")).closeSync(1);};',
        'if(process.platform==="win32"){',
        'const {dlopen,FFIType}=await import("bun:ffi");',
        'const k=dlopen("kernel32.dll",{GetStdHandle:{args:[FFIType.u32],returns:FFIType.ptr},SetHandleInformation:{args:[FFIType.ptr,FFIType.u32,FFIType.u32],returns:FFIType.i32},CloseHandle:{args:[FFIType.ptr],returns:FFIType.i32}}).symbols;',
        "const raw=k.GetStdHandle(0xfffffff5);",
        'const out=typeof raw==="bigint"?Number(raw):raw;',
        "if(out){k.SetHandleInformation(out,1,0);closeStdout=()=>{k.CloseHandle(out);};}",
        "}",
        'const child=Bun.spawn([process.execPath,"-e","process.on(\'SIGTERM\',()=>{});setInterval(()=>{},1000)"],{stdout:"ignore",windowsHide:true});\n',
        readFileSync(file, "utf8")
          .replace(
            "const req=JSON.parse(line);",
            "const req=JSON.parse(line);if(req.params?.args?.closeOutput){await closeStdout();return;}"
          )
          .replace("pid:process.pid", "pid:process.pid,child:child.pid"),
      ].join("")
    );
    installPluginFromDir(src);
    const report = join(root, "exit-pids");
    if (stop === "host exit") {
      elsewhere(`import {loadPlugins,registeredPluginTools} from "./loader.ts";
      await loadPlugins();
      const ids=await registeredPluginTools()[0].run({});
      await Bun.sleep(100);
      await Bun.write(${JSON.stringify(report)},JSON.stringify(ids));
      process.exit(0);`);
    } else await loadPlugins();
    const ids = z
      .object({ pid: z.number(), child: z.number() })
      .parse(
        stop === "host exit"
          ? JSON.parse(readFileSync(report, "utf8"))
          : await tool()?.run({})
      );
    await Bun.sleep(100);
    try {
      if (stop === "revocation") {
        await setPluginEnabled("probe", false);
        await reconcilePlugins();
      } else if (stop === "stdout closing") {
        await tool()
          ?.run({ closeOutput: true })
          .catch(() => undefined);
      }
      await Bun.sleep(850);
      for (const pid of [ids.pid, ids.child])
        expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      for (const pid of [ids.pid, ids.child])
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
    }
  });
test("an unrelated answer ignores a held plugin lock and settlement yields", async () => {
  const first = installPluginFromDir(fixture(), { enabled: false });
  setPluginPendingApproval("probe", "mine", "now", dir, first.installId);
  const path = join(dir, "state.lock");
  const owner = takeOwned(path);
  if (owner === null) throw new Error("lock busy");
  const timer = setTimeout(() => {
    releasePath(path, owner);
  }, 60);
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => settlePluginApproval("other", ["allow"])),
      Bun.sleep(150).then(() => "blocked"),
    ]);
    expect(result).toBeNull();
    expect(await settlePluginApproval("mine", ["allow"])).toEqual({
      id: "probe",
      approved: true,
    });
  } finally {
    clearTimeout(timer);
    releasePath(path, owner);
  }
}, 15000);
test("enable after revocation during startup retries unchanged inputs", async () => {
  installPluginFromDir(fixture("probe", "one", 200));
  const loading = loadPlugins();
  await until(() => lines().length === 1);
  await setPluginEnabled("probe", false);
  await loading;
  await setPluginEnabled("probe", true);
  await Bun.sleep(1150);
  await reconcilePlugins();
  expect(tool()).toBeDefined();
});
test("before refresh disabled registrations disappear including the payments health provider", async () => {
  installPluginFromDir(fixture());
  await loadPlugins();
  await setPluginEnabled("probe", false);
  expect([payments(), tool(), registeredPluginActions()[0]]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

for (const stop of ["host exit", "worker termination"])
  test(`search plugin heartbeats stop on ${stop}`, async () => {
    const src = fixture();
    const beat = join(root, "heartbeat");
    const snapshot = join(root, "snapshot");
    const file = join(src, "server.mjs");
    writeFileSync(
      file,
      `process.on("SIGTERM",()=>{});setInterval(()=>appendFileSync(${JSON.stringify(beat)},process.pid+"\\n"),30);\n${readFileSync(file, "utf8")}`
    );
    installPluginFromDir(src);
    try {
      elsewhere(`import {Worker} from "node:worker_threads";
 import {existsSync} from "node:fs";
 import {trackWorkerChildren} from "./plugin-process.ts";
 const worker=new Worker(new URL("../host/search/search-worker.ts",import.meta.url));
 trackWorkerChildren(worker);
 for(let i=0;i<120&&!existsSync(${JSON.stringify(beat)});i++)await Bun.sleep(20);
 if(${stop === "worker termination"}){
 await worker.terminate();
 await Bun.sleep(500);
 await Bun.write(${JSON.stringify(snapshot)},await Bun.file(${JSON.stringify(beat)}).text());
 await Bun.sleep(250);
 }
 process.exit(0);`);
      await Bun.sleep(450);
      const before = readFileSync(
        stop === "host exit" ? beat : snapshot,
        "utf8"
      );
      await Bun.sleep(180);
      expect(readFileSync(beat, "utf8")).toBe(before);
    } finally {
      if (existsSync(beat)) {
        const pid = Number(
          readFileSync(beat, "utf8").trim().split("\n").at(-1)
        );
        if (pid > 1)
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            /* gone */
          }
        rmSync(beat);
      }
    }
  });

test("isolated runDir keeps install folder unlocked, enforces real authority and cleans up on close", async () => {
  const src = fixture();
  const file = join(src, "server.mjs");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      "pid:process.pid",
      "pid:process.pid,cwd:process.cwd()"
    )
  );
  const installed = installPluginFromDir(src);
  const installedDir = realpathSync(join(dir, "probe"));
  const manifest = PluginManifest.parse(
    JSON.parse(readFileSync(join(installedDir, "plugin.json"), "utf8"))
  );
  const { handle, plugin } = await createSubprocessPlugin(
    manifest,
    installedDir,
    join(LIFE_STATE_DIR, "plugin-data", "probe"),
    {},
    installed.installId,
    {}
  );
  let runCwd: string | undefined;
  try {
    const answer = z
      .object({ cwd: z.string() })
      .parse(await plugin.tools?.[0]?.run({}));
    runCwd = answer.cwd;
    expect(runCwd).not.toBe(installedDir);
    expect(existsSync(runCwd)).toBe(true);
    await setPluginEnabled("probe", false);
    await expect(plugin.tools?.[0]?.run({})).rejects.toThrow();
  } finally {
    handle.close();
  }
  expect(existsSync(runCwd)).toBe(false);
});

test("pill updates are bounded, declarative and capability scoped", () => {
  const block = {
    headline: "18:24",
    detail: "Second round",
    progress: 0.5,
    accent: "ok" as const,
  };
  expect(parsePillUpdate(["pill"], { block })).toEqual(block);
  expect(parsePillUpdate(["pill"], { block: null })).toBeNull();
  expect(() => parsePillUpdate([], { block })).toThrow("pill capability");
  const chat = { ...block, action: "openChat" as const };
  expect(() => parsePillUpdate(["pill"], { block: chat })).toThrow(
    "chat capability"
  );
  expect(parsePillUpdate(["pill", "chat"], { block: chat })).toEqual(chat);
  for (const invalid of [
    { headline: " " },
    { headline: "a\nb" },
    { headline: "\uD835" },
    { headline: "x".repeat(49) },
    { detail: "line1\nline2" },
    { detail: "x".repeat(101) },
    { progress: -1 },
    { progress: 1.01 },
    { accent: "other" },
    { action: "runCommand" },
    { pluginId: "other" },
    { html: "<script>" },
  ]) {
    expect(() =>
      parsePillUpdate(["pill"], { block: { ...block, ...invalid } })
    ).toThrow("invalid pill block");
  }
});

test("a stalled command cannot hold a pill read and revocation hides the last update", async () => {
  for (const id of ["probe", "other"]) {
    const folder = fixture(id);
    writeFileSync(
      join(folder, "plugin.json"),
      JSON.stringify({
        id,
        name: id,
        command: ["bun", "server.mjs"],
        capabilities: ["pill"],
      })
    );
    writeFileSync(
      join(folder, "server.mjs"),
      `
      import {createInterface} from "node:readline";
      const id = process.env.LIFE_PLUGIN_ID;
      createInterface({input:process.stdin}).on("line", line=>{
        const request=JSON.parse(line);
        if(request.method!=="initialize") return;
        console.log(JSON.stringify({jsonrpc:"2.0", id:"update", method:"host.setPillBlock",
          params:{block:{headline:id==="probe"?"Ready":42}}}));
        console.log(JSON.stringify({id:request.id,result:{id,name:id}}));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000);
      });
    `
    );
    installPluginFromDir(folder);
  }
  await loadPlugins();
  expect(readPluginPillBlocks()).toEqual([
    { pluginId: "probe", headline: "Ready" },
  ]);
  await setPluginEnabled("probe", false);
  expect(readPluginPillBlocks()).toEqual([]);
}, 3000);

test("a pill-only plugin that exits is restarted by refresh after backoff", async () => {
  const folder = fixture("timer");
  const countFile = join(folder, "starts.txt");
  writeFileSync(countFile, "0");
  writeFileSync(
    join(folder, "plugin.json"),
    JSON.stringify({
      id: "timer",
      name: "Timer",
      command: ["bun", "server.mjs"],
      capabilities: ["pill"],
    })
  );
  writeFileSync(
    join(folder, "server.mjs"),
    `
    import { readFileSync, writeFileSync } from "node:fs";
    import { createInterface } from "node:readline";
    const countFile = ${JSON.stringify(countFile)};
    const run = Number(readFileSync(countFile, "utf8")) + 1;
    writeFileSync(countFile, String(run));
    createInterface({ input: process.stdin }).on("line", line => {
      const request = JSON.parse(line);
      if (request.method !== "initialize") return;
      console.log(JSON.stringify({
        jsonrpc: "2.0",
        id: "update",
        method: "host.setPillBlock",
        params: { block: { headline: "Run " + run } },
      }));
      console.log(JSON.stringify({ id: request.id, result: { id: "timer", name: "Timer" } }));
      if (run === 1) setTimeout(() => process.exit(1), 50);
    });
  `
  );
  installPluginFromDir(folder);
  await loadPlugins();
  expect(readPluginPillBlocks()).toEqual([
    { pluginId: "timer", headline: "Run 1" },
  ]);
  // Wait for the first process to exit and clear its block.
  for (let i = 0; i < 30 && readPluginPillBlocks().length > 0; i++) {
    await Bun.sleep(25);
  }
  expect(readPluginPillBlocks()).toEqual([]);
  // Wait past the 500ms first crash backoff, then refresh.
  await Bun.sleep(600);
  await loadPlugins();
  expect(readPluginPillBlocks()).toEqual([
    { pluginId: "timer", headline: "Run 2" },
  ]);
}, 5000);

test("loadPlugins capabilities filter spawns only matching plugins", async () => {
  const makeCapPlugin = (
    id: string,
    capabilities: string[],
    extraManifest: Record<string, unknown> = {}
  ) => {
    const folder = join(root, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "plugin.json"),
      JSON.stringify({
        capabilities,
        command: ["bun", "server.mjs"],
        id,
        name: id,
        ...extraManifest,
      })
    );
    writeFileSync(
      join(folder, "server.mjs"),
      `
      import { createInterface } from "node:readline";
      import { appendFileSync } from "node:fs";
      const id = process.env.LIFE_PLUGIN_ID;
      const integration = { privacy: "Local.", requirements: [], value: { ask: "a", answer: "b" } };
      createInterface({ input: process.stdin }).on("line", line => {
        const req = JSON.parse(line);
        if (req.method !== "initialize") return;
        appendFileSync(${JSON.stringify(logFile)}, id + " started\\n");
        const result = {
          id,
          name: id,
          ...(id === "probe" ? { source: { kind: "chat", label: id, integration, holding: null } } : {}),
          ...(id === "second" ? { tools: [{ name: "echo", description: "Echo" }] } : {}),
        };
        console.log(JSON.stringify({ id: req.id, result }));
      });
      `
    );
    installPluginFromDir(folder);
  };
  makeCapPlugin("probe", ["source"]);
  makeCapPlugin("other", ["events"], { events: ["day.closed"] });
  makeCapPlugin("second", ["tools"]);

  expect(await loadPlugins({ capabilities: ["source"] })).toEqual({
    loaded: ["probe"],
    skipped: [],
  });
  expect(lines()).toEqual(["probe started"]);

  closePlugins();
  rmSync(logFile, { force: true });

  expect(await loadPlugins({ capabilities: ["events"] })).toEqual({
    loaded: ["other"],
    skipped: [],
  });
  expect(lines()).toEqual(["other started"]);
});

test("trackWorkerChildren cleans up leaked plugin runDir on worker termination", () => {
  const src = fixture();
  const runDirFile = join(root, "worker-rundir");
  const file = join(src, "server.mjs");
  writeFileSync(
    file,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(runDirFile)}, process.cwd());\n${readFileSync(file, "utf8")}`
  );
  installPluginFromDir(src);
  try {
    elsewhere(`import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { trackWorkerChildren } from "./plugin-process.ts";
const worker = new Worker(new URL("../host/search/search-worker.ts", import.meta.url));
trackWorkerChildren(worker);
for (let i = 0; i < 120 && !existsSync(${JSON.stringify(runDirFile)}); i++) await Bun.sleep(20);
await worker.terminate();
await Bun.sleep(150);
process.exit(0);`);
    expect(existsSync(runDirFile)).toBe(true);
    const leakedDir = readFileSync(runDirFile, "utf8").trim();
    expect(leakedDir).toContain("life-plugin-probe-");
    expect(existsSync(leakedDir)).toBe(false);
  } finally {
    rmSync(runDirFile, { force: true });
  }
});
