import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Hono } from "hono";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import * as corrections from "../../memory/corrections/corrections";
import { openMemoryStore } from "../../memory/index/memory-store";
import * as ledger from "../../memory/ledger/ledger-store";
import { LEDGER } from "../../memory/store/memory-paths";
import { PluginManifest } from "../../plugins/contract";
import { loadPlugins, closePlugins } from "../../plugins/loader";
import { soleVoice } from "../../plugins/voice-backend";
import * as macLink from "../connector/mac-link";
import * as oauth from "../connector/oauth-store";
import { answerSpeechRoutes } from "./answer-speech-routes";
import type { Admitted } from "./auth";

const at = clock().toISOString();
const path = `/life-answer-speech?wakeStart=${encodeURIComponent(at)}`;
const link = spyOn(macLink, "isOverMacLink");
const paired = spyOn(oauth, "isPairedToken");
let root: string;
let db: Database;
function request(extra: Record<string, unknown> = { phone: true }, url = path) {
  return new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", { clientId: "test", extra, scopes: [], token: "t" });
      return next();
    })
    .route("/", answerSpeechRoutes())
    .request(url);
}
const manifest = {
  capabilities: ["voice"],
  command: ["bun", "fake.ts"],
  id: "reader",
  name: "Reader",
};
function install(id = "reader", timeoutMs = 10000) {
  const dir = join(root, id);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, id, timeoutMs })
  );
  writeFileSync(
    join(dir, "fake.ts"),
    `
 import {createInterface} from "node:readline";
 import {writeFileSync} from "node:fs";
 const send=m=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
 const sound=(callId,pcm="AAA=")=>send({method:"voice.audio",params:{callId,pcm}});
 createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==="initialize")return send({id,result:{id:params.id,name:"Reader",voice:true}});
 if(method==="voice.stop"){writeFileSync("stopped","1");return}
 if(method!=="voice.speak"||params.callId!==id)return;
 writeFileSync("started","1");
 const done=()=>{send({id,result:null});sound(id,"AQI=")};
 sound(id-1,"AQI=");
 switch(params.words){
 case "overlap":sound(id);setTimeout(()=>sound(id),400);setTimeout(done,850);return;
 case "stall":return;
 case "hold":sound(id);return;
 case "twice":sound(id);sound(id);done();return;
 case "long":sound(id);setTimeout(()=>sound(id),5400);setTimeout(done,10500);return;
 case "burst":for(let i=0;i<16;i++)sound(id,"AAAA".repeat(16384));return;
 case "short":sound(id);done();return;
 default:send({id,error:{code:-1,message:"unexpected words"}});
 }
 });
 `
  );
}
function insert(
  answer: string | null = "short",
  key: string | null = null,
  turn = 1
) {
  db.run(
    "insert into thread_entry(asked_at,ask_key,wake_start,words,answer,answered_at,turn_id) values(?,?,?,?,?,?,?)",
    [
      at,
      key,
      key !== null ? null : at,
      "question",
      answer,
      answer === null ? null : at,
      turn,
    ]
  );
}
beforeEach(() => {
  setSettings({ agentService: {} });
  link.mockReturnValue(true);
  paired.mockReturnValue(true);
  root = mkdtempSync(join(tmpdir(), "speech-"));
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  db = new Database(AGENT_SERVICE_STORE, { create: true });
  db.exec(`pragma journal_mode=wal;${SCHEMA}`);
});
afterEach(() => {
  closePlugins();
  db.close();
  rmSync(AGENT_SERVICE_STORE, { force: true });
  rmSync(root, { recursive: true, force: true });
  link.mockReset();
  paired.mockReset();
  setSettings({ agentService: null });
});
async function start(timeoutMs?: number) {
  install("reader", timeoutMs);
  expect(await loadPlugins(root)).toEqual({ loaded: ["reader"], skipped: [] });
}
async function marker(name: string) {
  const file = join(root, "reader", name);
  for (let i = 0; i < 100 && !existsSync(file); i++) await Bun.sleep(10);
  expect(existsSync(file)).toBe(true);
}
const frames = async (r: Response) =>
  (await r.text())
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
function readerOf(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("missing stream");
  return reader;
}
const sound = { kind: "sound", entry: 1, pcm: "AAA=" };
const end = { kind: "end", entry: 1 };
test("only his phone over the link, exactly one provider, no other capabilities or memory", async () => {
  for (const extra of [{ macApp: true }, { agent: "main" }, {}])
    expect((await request(extra)).status).toBe(403);
  link.mockReturnValue(false);
  expect((await request()).status).toBe(403);
  link.mockReturnValue(true);
  expect((await request()).status).toBe(204);
  install();
  install("other");
  expect((await loadPlugins(root)).loaded.length).toBe(2);
  expect((await request()).status).toBe(204);
  for (const more of [
    { capabilities: ["voice", "tools"] },
    { permissions: { memoryRead: ["people"] } },
    { events: ["day.closed"] },
  ])
    expect(PluginManifest.safeParse({ ...manifest, ...more }).success).toBe(
      false
    );
});
test("phone ask waits for the answer, streams before completion, ignores unknown and late chunks", async () => {
  await start();
  insert(null);
  const response = await request();
  db.run("update thread_entry set answer='short',answered_at=?", [at]);
  expect(await frames(response)).toEqual([sound, end]);
  expect(await frames(await request())).toEqual([sound, end]);
});
test("recorded follow-up inherits its wake, shares once, then answers separately", async () => {
  await start();
  // The phone sent the first ask itself; the computer found the follow-up in the recording.
  insert("short");
  const key = "entry_abcdef123456";
  const asks = spyOn(ledger, "readLedgerAsksByIds").mockReturnValue([
    {
      id: key,
      at,
      after: { rootWakeStart: at },
      kind: "ask",
      result: "ok",
      via: "watch",
      schemaVersion: 1,
      target: "ask",
      why: "recorded continuation",
    },
  ]);
  try {
    insert("", key);
    expect(await frames(await request())).toEqual([
      { ...sound, entry: 2 },
      { ...end, entry: 2 },
    ]);

    const more = await request(undefined, `${path}&afterEntry=1`);
    insert("short", null, 1);
    expect(await frames(more)).toEqual([
      { ...sound, entry: 3 },
      { ...end, entry: 3 },
    ]);
  } finally {
    asks.mockRestore();
  }
});
test("a recorded follow-up with its own answer wins over the phone's older entry", async () => {
  await start();
  insert("hold");
  const key = "entry_abcdef654321";
  const asks = spyOn(ledger, "readLedgerAsksByIds").mockReturnValue([
    {
      id: key,
      at,
      after: { rootWakeStart: at },
      kind: "ask",
      result: "ok",
      via: "watch",
      schemaVersion: 1,
      target: "ask",
      why: "recorded continuation",
    },
  ]);
  try {
    insert("short", key, 2);
    const own = [
      { ...sound, entry: 2 },
      { ...end, entry: 2 },
    ];
    expect(await frames(await request())).toEqual(own);
    expect(
      await frames(await request(undefined, `${path}&afterEntry=1`))
    ).toEqual(own);
  } finally {
    asks.mockRestore();
  }
});
test("first chunk arrives while plugin waits, reader cancellation sends stop", async () => {
  await start();
  insert("hold");
  const reader = readerOf(await request());
  expect(
    JSON.parse(new TextDecoder().decode((await reader.read()).value))
  ).toEqual(sound);
  await reader.cancel();
  await marker("stopped");
});
test("the silence timeout resets through speech longer than ten seconds", async () => {
  await start();
  insert("long");
  expect(await frames(await request())).toEqual([sound, sound, end]);
}, 15000);
test("silence stops a stalled subprocess", async () => {
  await start(650);
  insert("stall");
  expect(await frames(await request())).toEqual([{ entry: 1, kind: "stop" }]);
});
test("a slow reader stops a burst before it can fill memory", async () => {
  await start();
  insert("burst");
  const response = await request();
  await marker("stopped");
  const got = await frames(response);
  expect(got.length).toBeLessThan(16);
  expect(got.at(-1)).toEqual({ entry: 1, kind: "stop" });
});
test.each(["stall", "hold"])("removal cancels speech %s", async (words) => {
  await start();
  insert(words);
  const response = await request();
  await marker("started");
  const reader = readerOf(response);
  if (words === "hold") await reader.read();
  db.run("update thread_entry set deleted_at=?", [at]);
  await marker("stopped");
  expect(
    JSON.parse(new TextDecoder().decode((await reader.read()).value))
  ).toEqual({ entry: 1, kind: "stop" });
});
test("deleted reference on a shared answer never reaches the provider", async () => {
  await start();
  insert();
  insert("");
  db.run("update thread_entry set refs='[\"hidden\"]' where id=1");
  const gone = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...corrections.deletionsNow(),
    refs: new Set(["hidden"]),
  });
  try {
    expect(await frames(await request())).toEqual([{ kind: "stop" }]);
    expect(existsSync(join(root, "reader", "started"))).toBe(false);
  } finally {
    gone.mockRestore();
  }
});
test("revoking a plugin prevents further audio", async () => {
  await start();
  const controller = new AbortController();
  let count = 0;
  const voice = soleVoice();
  if (!voice) throw new Error("missing plugin");
  const run = voice("twice", controller.signal, () => {
    count++;
    writeFileSync(
      join(root, "state.json"),
      JSON.stringify({ disabled: ["reader"] })
    );
    return true;
  });
  await expect(run).rejects.toThrow();
  expect(count).toBe(1);
});

test("only prose goes to the voice, with no visual payload or request text", async () => {
  await start();
  insert(
    'short\n```life:visual\n{"html":"private markup","fallback":"private fallback"}\n```'
  );
  expect(await frames(await request())).toEqual([sound, end]);
});

test("a replacement stops the old call and discards buffered sound", async () => {
  await start();
  insert("hold");
  const reader = readerOf(await request());
  await reader.read();
  insert("short", null, 2);
  expect(
    JSON.parse(new TextDecoder().decode((await reader.read()).value))
  ).toEqual({ entry: 1, kind: "stop" });
  await marker("stopped");
});

test("a withdrawn wake never speaks an older answer", async () => {
  await start();
  insert();
  insert(null);
  db.run("update thread_entry set deleted_at=? where id=2", [at]);
  expect(await frames(await request())).toEqual([{ kind: "stop" }]);
  expect(existsSync(join(root, "reader", "started"))).toBe(false);
});

test("an answer found in a recording matches within the live activity tolerance", async () => {
  await start();
  const key = "entry_123456abcdef";
  const asks = spyOn(ledger, "readLedgerAsksByIds").mockReturnValue([
    {
      id: key,
      at,
      after: { wakeStart: new Date(Date.parse(at) + 900).toISOString() },
      kind: "ask",
      result: "ok",
      via: "watch",
      schemaVersion: 1,
      target: "ask",
      why: "recorded wake",
    },
  ]);
  try {
    insert("short", key);
    expect(await frames(await request())).toEqual([sound, end]);
  } finally {
    asks.mockRestore();
  }
});

test("a failed entry does not send its words to a provider", async () => {
  await start();
  insert();
  db.run("update thread_entry set error='failed'");
  expect(await frames(await request())).toEqual([{ kind: "stop" }]);
  expect(existsSync(join(root, "reader", "started"))).toBe(false);
});

test("one silent call leaves an overlapping stream alive", async () => {
  await start(650);
  const voice = soleVoice();
  if (!voice) throw new Error("missing provider");
  const signal = new AbortController().signal;
  const results = await Promise.allSettled([
    voice("stall", signal, () => true),
    voice("overlap", signal, () => true),
  ]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
  await marker("stopped");
});

test("phone disconnect through pipe before sound cancels the wait", async () => {
  await start();
  insert(null);
  const stopped = Promise.withResolvers<number | null>();
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const result = await new Hono<Admitted>()
        .use((c, next) => {
          c.set("auth", {
            clientId: "test",
            extra: { phone: true },
            scopes: [],
            token: "t",
          });
          return next();
        })
        .route("/", answerSpeechRoutes())
        .fetch(req);
      req.signal.addEventListener("abort", () => closed.resolve());
      opened.resolve();
      return result;
    },
  });
  let sent = false;
  const run = macLink.pipe(
    {
      recv: {
        read: () => {
          const bytes = sent
            ? []
            : [
                ...Buffer.from(
                  `GET ${path} HTTP/1.0\r\nHost: life\r\nConnection: close\r\n\r\n`
                ),
              ];
          sent = true;
          return Promise.resolve(bytes);
        },
        stop: () => Promise.resolve(),
      },
      send: {
        stopped: () => stopped.promise,
        writeAll: () => Promise.resolve(),
        finish: () => Promise.resolve(),
        reset: () => Promise.resolve(),
      },
    },
    server.port
  );
  try {
    await opened.promise;
    stopped.resolve(0);
    await Promise.race([closed.promise, Bun.sleep(300)]);
    db.run("update thread_entry set answer='short',answered_at=?", [at]);
    await run;
    await Bun.sleep(200);
    expect(existsSync(join(root, "reader", "started"))).toBe(false);
  } finally {
    await server.stop(true);
  }
});

test("direct wake skips recording lookup with a locked ledger", async () => {
  await start();
  insert("short", "entry_aaaaaa000000");
  insert();
  const lock = openMemoryStore().db;
  const asks = spyOn(ledger, "readLedgerAsksByIds");
  try {
    lock.run("begin immediate");
    expect(await frames(await request())).toEqual([
      { ...sound, entry: 2 },
      { ...end, entry: 2 },
    ]);
    expect(asks).not.toHaveBeenCalled();
  } finally {
    lock.close();
    asks.mockRestore();
  }
});

test("recorded wake retries unresolved keys without a newer entry", async () => {
  await start();
  const key = "entry_123456789abc";
  insert("short", key);
  const lock = openMemoryStore().db;
  const asks = spyOn(ledger, "readLedgerAsksByIds");
  try {
    lock.run("begin immediate");
    mkdirSync(dirname(LEDGER), { recursive: true });
    appendFileSync(
      LEDGER,
      `${JSON.stringify({ id: key, at, kind: "ask", after: { wakeStart: at }, result: "ok", schemaVersion: 1, target: "ask", via: "watch", why: "recorded" })}\n`
    );
    const before = performance.now();
    const response = await request();
    expect(performance.now() - before).toBeLessThan(500);
    expect(asks).toHaveBeenCalledWith([key], 0);
    lock.run("commit");
    db.run("update thread_entry set words='changed'");
    expect(await frames(response)).toEqual([sound, end]);
    expect(asks).toHaveBeenCalledTimes(2);
  } finally {
    lock.close();
    asks.mockRestore();
  }
}, 15000);

test("an unrelated new entry looks up only its own recording key", async () => {
  await start();
  const first = "entry_666666666666";
  const next = "entry_777777777777";
  insert(null, first);
  const asks = spyOn(ledger, "readLedgerAsksByIds")
    .mockReturnValueOnce([
      {
        id: first,
        at,
        kind: "ask",
        after: { wakeStart: at },
        result: "ok",
        schemaVersion: 1,
        target: "ask",
        via: "watch",
        why: "recorded",
      },
    ])
    .mockReturnValue([
      {
        id: next,
        at,
        kind: "ask",
        after: { wakeStart: new Date(Date.parse(at) - 60000).toISOString() },
        result: "ok",
        schemaVersion: 1,
        target: "ask",
        via: "watch",
        why: "another recording",
      },
    ]);
  try {
    const response = await request();
    insert("other", next, 2);
    db.run("update thread_entry set answer='short',answered_at=? where id=1", [
      at,
    ]);
    expect(await frames(response)).toEqual([sound, end]);
    expect(asks.mock.calls.map((args) => args[0])).toEqual([[first], [next]]);
  } finally {
    asks.mockRestore();
  }
});
