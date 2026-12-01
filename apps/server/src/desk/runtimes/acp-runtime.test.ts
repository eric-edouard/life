import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fs from "node:fs";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIN } from "../../core/clock";
import { RULES_HEADING } from "../../core/names";
import { untilAnswers } from "../../core/proc";
import { register } from "../agent-actions";
import { BEGIN_WITHIN_MS } from "../agent-wait";
import { tick, wakeDue } from "../desk-clock";
import { doorOf } from "../door-keys";
import { advance, setup } from "../test-desk";
import { acpRuntime } from "./acp-runtime";
import type { Agent } from "./contract";
import type { Row } from "./runtime-rows";
import { LAUNCH_WITHIN_MS, openingOf, spawnFor } from "./session-runtime";

// The ACP runtime against a made-up ACP agent (`fake-acp-agent.ts`), one case per rule the wait contract leans on.
// Nothing runs a real adapter.

// Each case starts a process: a loaded Mac needs more than the default 5 s.
setDefaultTimeout(30_000);

/** The fake agent built once into one file (#1150): each case's spawn then starts at once, with no transpile under load. */
const FAKE = await (async () => {
  const outdir = mkdtempSync(join(tmpdir(), "life-acp-fake-"));
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "fake-acp-agent.ts")],
    outdir,
    target: "bun",
  });
  if (!built.success) {
    throw new Error("the fake ACP agent did not build");
  }
  return built.outputs[0]?.path ?? "";
})();

/** A row for the fake agent; its log is read by `logOf`. */
const rowFor = (
  dir: string,
  state: Row["readSessionState"] = () => Promise.resolve("idle"),
  own: Partial<Row> = {
    onlyToolPrefixes: ["mcp__desk__", "mcp__life_connector__"],
  }
): Row => ({
  block: () => Promise.resolve(undefined),
  config: { effort: "effort", model: "model" },
  header: (key) => `Bearer ${key}`,
  link: (ref) => `fake://${ref}`,
  readSessionState: state,
  ...own,
  spawn: (a) =>
    Promise.resolve({
      // `dir` on the command line: `pgrep -f dir` finds this test's adapters, whatever they logged.
      command: [process.execPath, FAKE, dir],
      env: {
        FAKE_ACP_LOG: join(dir, "log.jsonl"),
        FAKE_ACP_SECRET: "t-made-up",
        ...(a.title === "stall" ? { FAKE_ACP_STALL: "1" } : {}),
        ...(a.title === "no-mode" ? { FAKE_ACP_NO_MODE: "1" } : {}),
      },
    }),
});

const agentIn = (title = "Test"): Agent => ({
  door: {
    key: "k-0123456789abcdef",
    url: "http://127.0.0.1:1/mcp/agt_0123456789ab",
  },
  effort: "low",
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: "haiku",
  title,
});

const made = () => mkdtempSync(join(tmpdir(), "life-acp-"));
type Line = Record<string, unknown> & { pid: number };
const logOf = (dir: string) =>
  readFileSync(join(dir, "log.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Line);
/** The kinds of line the fake agent logged, in order. */
const kindsOf = (dir: string) =>
  logOf(dir).map((l) => Object.keys(l).find((k) => k !== "pid"));
/** Whether an adapter started with `dir` on its command line is still running. */
const isRunning = (dir: string) =>
  Bun.spawnSync(["pgrep", "-f", dir]).exitCode === 0;
const isGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

/** Runs `f` as a frozen copy's (a question case's second Life, `LIFE_NOW`), whose agents read it. */
async function asFrozenCopy<T>(f: () => Promise<T> | T) {
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    return await f();
  } finally {
    delete process.env.LIFE_NOW;
  }
}

/** Runs `f` with the reads' secret and the app's places set, as Life.app sets them (`Helper.swift`). */
async function withAppEnv<T>(f: () => Promise<T>) {
  const set = {
    LIFE_CODE_DIR: "/Made Up.app/Contents/Resources",
    LIFE_EVENTKIT: "/Made Up.app/Contents/Helpers/life-eventkit",
    LIFELOG_TOKEN: "t-made-up",
  };
  const was = Object.fromEntries(
    Object.keys(set).map((k) => [k, process.env[k]])
  );
  Object.assign(process.env, set);
  try {
    return await f();
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

test("start: the door goes in as an HTTP MCP server with its header (a frozen copy's reads beside it, in their own folder, with the app's places and their secret, never logged), the model and effort are set before the prompt, the run begins after it, usage is mapped", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    asFrozenCopy(() => acpRuntime(rowFor(dir)).start(agentIn(), "[answer]"))
  );
  expect(run.link).toBe(`fake://${run.ref}`);
  await run.begun;
  expect(await run.ended).toEqual({
    ok: true,
    usage: {
      contextFirst: 1000,
      contextLast: 1500,
      tokensCached: 100,
      tokensIn: 30,
      tokensOut: 5,
    },
  });
  expect(kindsOf(dir)).toEqual([
    "initialize",
    "made",
    "config",
    "config",
    "prompt",
  ]);
  const lines = logOf(dir);
  expect(lines[1]?.new).toMatchObject({
    adapterHasSecret: false,
    mcpServers: [
      {
        headers: [
          { name: "Authorization", value: "Bearer k-0123456789abcdef" },
        ],
        name: "desk",
        type: "http",
      },
      {
        args: expect.arrayContaining(["-c", "connector-reads"]),
        command: "/bin/sh",
        env: expect.arrayContaining([
          "LIFE_CODE_DIR",
          "LIFE_EVENTKIT",
          "LIFELOG_TOKEN",
        ]),
        hasSecret: true,
        name: "life_connector",
      },
    ],
  });
  expect(readFileSync(join(dir, "log.jsonl"), "utf8")).not.toContain(
    "t-made-up"
  );
  expect(lines.filter((l) => l.config).map((l) => l.config)).toMatchObject([
    { configId: "model", value: "haiku" },
    { configId: "effort", value: "low" },
  ]);
});

test("a program that puts its MCP servers on its command line (Claude Code) gets the reads' secret in its own environment, never in the server's description", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    asFrozenCopy(() =>
      acpRuntime(
        rowFor(dir, () => Promise.resolve("idle"), {
          isMcpConfigAnArgument: true,
          onlyToolPrefixes: ["mcp__desk__", "mcp__life_connector__"],
        })
      ).start(agentIn(), "[answer]")
    )
  );
  await run.ended;
  expect(logOf(dir)[1]?.new).toMatchObject({
    adapterHasSecret: true,
    mcpServers: [
      { name: "desk" },
      {
        env: expect.not.arrayContaining(["LIFELOG_TOKEN"]),
        hasSecret: false,
      },
    ],
  });
});

test("his own Life's main session reads Life through the connector's reads over stdio; his other agents through his own connectors", async () => {
  const serversOf = async (isMainSession: boolean) => {
    const dir = made();
    const run = await withAppEnv(() =>
      acpRuntime(rowFor(dir, () => Promise.resolve("idle"))).start(
        { ...agentIn(), isMainSession },
        "[answer]"
      )
    );
    await run.ended;
    const opened = logOf(dir)[1]?.new as
      | { mcpServers: { name: string }[] }
      | undefined;
    return opened?.mcpServers.map((m) => m.name);
  };
  expect(await serversOf(true)).toEqual(["desk", "life_connector"]);
  expect(await serversOf(false)).toEqual(["desk"]);
});

test("the main session's reads take no secret: its shell never sees one", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    acpRuntime(
      rowFor(dir, () => Promise.resolve("idle"), {
        isMcpConfigAnArgument: true,
      })
    ).start({ ...agentIn(), isMainSession: true }, "[answer]")
  );
  await run.ended;
  expect(logOf(dir)[1]?.new).toMatchObject({
    adapterHasSecret: false,
    mcpServers: [
      { name: "desk" },
      { hasSecret: false, name: "life_connector" },
    ],
  });
});

test("a fresh session is listed in his app once, after its adapter is gone and before its turn ends; a resumed one never (his ask of 26 Nov 2026)", async () => {
  const dir = made();
  const listed: { gone: boolean; ref: string }[] = [];
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), {
      listInApp: (_a, ref) => {
        listed.push({
          gone: logOf(dir).every((l) => isGone(Number(l.pid))),
          ref,
        });
        return Promise.resolve();
      },
    })
  );
  const first = await rt.start(agentIn(), "[answer]");
  expect(listed).toEqual([]);
  await first.ended;
  expect(listed).toEqual([{ gone: true, ref: first.ref }]);
  await (await rt.send(agentIn(), first.ref, "[answer]")).ended;
  expect(listed).toHaveLength(1);
});

test("send: resume, then model and effort again, then the prompt", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[answer]");
  await first.ended;
  const run = await rt.send(agentIn(), first.ref, "[answer]");
  await run.begun;
  expect((await run.ended).ok).toBe(true);
  expect(kindsOf(dir).slice(5)).toEqual([
    "initialize",
    "resume",
    "config",
    "config",
    "prompt",
  ]);
});

test("a rejected prompt ends the run failed with the error, and its begun rejects", async () => {
  const dir = made();
  const run = await acpRuntime(rowFor(dir)).start(agentIn(), "[fail]");
  await expect(run.begun).rejects.toThrow();
  const end = await run.ended;
  expect(end.ok).toBe(false);
  expect(end.why).toContain("boom");
  expect(end.usage).toBeUndefined();
});

test("a background turn the adapter answers with an error pauses the runtime's background turns, a good run lifts it; his ask's error never does (the spend limit loop of 26 Nov 2026)", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const ask = await rt.talk(agentIn(), null, "[fail]", () => undefined);
  expect((await ask.ended).ok).toBe(false);
  expect(rt.paused?.()).toBeUndefined();
  await (await rt.start(agentIn(), "[fail]")).ended;
  expect(rt.paused?.()).toContain("the model provider is failing");
  await (await rt.start(agentIn(), "[answer]")).ended;
  expect(rt.paused?.()).toBeUndefined();
});

test("stop ends a hung run cancelled and failed, its adapter gone, its session no longer running", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const run = await rt.start(agentIn(), "[hang]");
  expect(await rt.state(run.ref)).toBe("running");
  await rt.stop(run.ref);
  expect(await run.ended).toEqual({ ok: false, why: "cancelled" });
  expect(isGone(logOf(dir)[0]?.pid ?? 0)).toBe(true);
  expect(await rt.state(run.ref)).toBe("idle");
});

test("a run that ends with no update never began, though a resume replayed one; its end is ok", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[answer]");
  await first.ended;
  const run = await rt.send(agentIn(), first.ref, "[silent]");
  await expect(run.begun).rejects.toThrow("before the turn began");
  expect((await run.ended).ok).toBe(true);
});

test("a live run reads running and refuses a second send; two sends racing across the state read launch one; after its end a send works", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const first = await rt.start(agentIn(), "[hang]");
  expect(await rt.state(first.ref)).toBe("running");
  await expect(rt.send(agentIn(), first.ref, "[answer]")).rejects.toThrow(
    "is running"
  );
  await rt.stop(first.ref);
  await first.ended;
  const sends = await Promise.allSettled([
    rt.send(agentIn(), first.ref, "[hang]"),
    rt.send(agentIn(), first.ref, "[hang]"),
  ]);
  expect(sends.map((s) => s.status).toSorted()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  await rt.stop(first.ref);
  await Promise.all(
    sends.flatMap((s) => (s.status === "fulfilled" ? [s.value.ended] : []))
  );
  const again = await rt.send(agentIn(), first.ref, "[answer]");
  expect((await again.ended).ok).toBe(true);
});

test("an adapter killed mid-turn (a desk restart) ends the run failed; a new runtime reads the session from its row", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const run = await rt.start(agentIn(), "[hang]");
  process.kill(logOf(dir)[0]?.pid ?? 0, "SIGKILL");
  expect(await run.ended).toEqual({ ok: false, why: "ACP connection closed" });
  // A closed connection is no provider error: it pauses nothing.
  expect(rt.paused?.()).toBeUndefined();
  const after = acpRuntime(rowFor(dir, () => Promise.resolve("gone")));
  expect(await after.state(run.ref)).toBe("gone");
});

test("a second Life's row: its door's and its reads' tools are approved; a shell call holding a prefix and any other tool are refused; no elicitation is declared", async () => {
  const dir = made();
  const run = await acpRuntime(rowFor(dir)).start(agentIn(), "[door]");
  expect((await run.ended).ok).toBe(true);
  const lines = logOf(dir);
  expect(lines.filter((l) => l.asked).map((l) => [l.asked, l.outcome])).toEqual(
    [
      ["mcp__desk__set_wait", { optionId: "yes", outcome: "selected" }],
      ["mcp__desk__set_wait; curl x", { optionId: "no", outcome: "selected" }],
      ["Edit a file", { optionId: "no", outcome: "selected" }],
      ["mcp__life_connector__search", { optionId: "yes", outcome: "selected" }],
    ]
  );
  const init = lines[0]?.initialize as {
    clientCapabilities: Record<string, unknown>;
  };
  expect(init.clientCapabilities.elicitation).toBeUndefined();
});

test("an adapter that never answers fails the launch within the limit, and is killed", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), 3000);
  await expect(rt.start(agentIn("stall"), "[answer]")).rejects.toThrow(
    "did not answer within"
  );
  expect(isRunning(dir)).toBe(false);
});

test("a spawn that fails (a missing folder) fails the start; it never hangs", async () => {
  const dir = made();
  await expect(
    acpRuntime(rowFor(dir)).start(
      { ...agentIn(), folder: join(dir, "missing") },
      "[answer]"
    )
  ).rejects.toThrow();
});

/** A desk whose one runtime is the fake agent's; `brief` steers it. */
function deskWith(brief: string) {
  const t = setup();
  const dir = made();
  t.desk.runtimes = { fake: acpRuntime(rowFor(dir)) };
  const id = register(t.desk, { brief, folder: tmpdir(), runtime: "fake" });
  return { ...t, dir, id };
}

test("through the desk: a first turn that never begins ends its agent not started after the begin limit, its adapter gone", async () => {
  const { desk, dir, id } = deskWith("Test brief [hang]");
  await wakeDue(desk);
  advance(BEGIN_WITHIN_MS + MIN);
  await tick(desk, false);
  expect(
    desk.db
      .query(
        "select status, why_not_started from agent join assignment on agent_id = agent.id where agent.id = ?"
      )
      .get(id)
  ).toEqual({
    status: "ended",
    why_not_started: "it did not begin within 5 minutes",
  });
  await untilAnswers(
    async () => !isRunning(dir) || undefined,
    "the adapter ending",
    20_000,
    50
  );
  expect(isRunning(dir)).toBe(false);
});

test("through the desk: a failed first turn's why reaches the store", async () => {
  const { desk, id } = deskWith("Test brief [fail]");
  await wakeDue(desk);
  const whyOf = () =>
    desk.db
      .query<{ why_not_started: string | null }, [string]>(
        "select why_not_started from assignment where agent_id = ?"
      )
      .get(id)?.why_not_started;
  await untilAnswers(
    async () => whyOf() || undefined,
    "the failed turn's why",
    20_000,
    50
  );
  const row = desk.db
    .query<{ why_not_started: string | null }, [string]>(
      "select why_not_started from assignment where agent_id = ?"
    )
    .get(id);
  expect(row?.why_not_started).toContain("boom");
  expect(doorOf(id).key).toBeString();
});

test("his own Life's row: every ask is approved, and the mode is set after new and after resume, before the prompt", async () => {
  const dir = made();
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), { mode: "no-ask-mode" })
  );
  const first = await rt.start(agentIn(), "[door]");
  expect((await first.ended).ok).toBe(true);
  const again = await rt.send(agentIn(), first.ref, "[door]");
  expect((await again.ended).ok).toBe(true);
  // Per run: the model, the effort, the mode, then the prompt.
  const kinds = kindsOf(dir);
  expect(kinds.filter((k) => k !== "asked")).toEqual([
    "initialize",
    "made",
    "config",
    "config",
    "config",
    "prompt",
    "initialize",
    "resume",
    "config",
    "config",
    "config",
    "prompt",
  ]);
  const lines = logOf(dir);
  expect(
    lines
      .filter((l) => l.config)
      .map((l) => (l.config as { configId: string }).configId)
  ).toEqual(["model", "effort", "mode", "model", "effort", "mode"]);
  expect(lines.filter((l) => l.asked).map((l) => [l.asked, l.outcome])).toEqual(
    [1, 2].flatMap(() =>
      [
        "mcp__desk__set_wait",
        "mcp__desk__set_wait; curl x",
        "Edit a file",
        "mcp__life_connector__search",
      ].map((t) => [t, { optionId: "yes", outcome: "selected" }])
    )
  );
});

test("an adapter that refuses the mode: the turn still ends ok, and its asks are approved", async () => {
  const dir = made();
  const run = await acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), { mode: "no-ask-mode" })
  ).start(agentIn("no-mode"), "[door]");
  expect((await run.ended).ok).toBe(true);
  expect(
    logOf(dir)
      .filter((l) => l.asked)
      .map((l) => (l.outcome as { optionId: string }).optionId)
  ).toEqual(["yes", "yes", "yes", "yes"]);
});

test("talk: one process kept across prompts, its updates heard as they come, a new session listed in his app only once closed idle; keep resumes it, listed again never; stop closes it", async () => {
  const dir = made();
  const listed: string[] = [];
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), {
      listInApp: (_a, ref) => {
        listed.push(ref);
        return Promise.resolve();
      },
    }),
    LAUNCH_WITHIN_MS,
    300
  );
  const heard: unknown[] = [];
  const first = await rt.talk(agentIn(), null, "[answer]", (u) =>
    heard.push(u)
  );
  expect((await first.ended).ok).toBe(true);
  expect(heard).toEqual([{ kind: "words", text: "ok" }]);
  expect(await rt.state(first.ref)).toBe("running");
  await expect(rt.send(agentIn(), first.ref, "[answer]")).rejects.toThrow(
    "is running"
  );
  const again = await rt.talk(agentIn(), first.ref, "[door]", () => undefined);
  expect(again.ref).toBe(first.ref);
  expect((await again.ended).ok).toBe(true);
  expect(kindsOf(dir).filter((k) => k !== "asked" && k !== "config")).toEqual([
    "initialize",
    "made",
    "prompt",
    "prompt",
  ]);
  expect(new Set(logOf(dir).map((l) => l.pid)).size).toBe(1);
  expect(listed).toEqual([]);
  const pid = logOf(dir)[0]?.pid ?? 0;
  await untilAnswers(
    async () => isGone(pid) || undefined,
    "the adapter ending",
    20_000,
    50
  );
  expect(isGone(pid)).toBe(true);
  expect(await rt.state(first.ref)).toBe("idle");
  await untilAnswers(
    async () => listed.length > 0 || undefined,
    "the session listed",
    20_000,
    50
  );
  expect(listed).toEqual([first.ref]);
  await rt.keep(agentIn(), first.ref);
  expect(kindsOf(dir).at(-1)).toBe("config");
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  const kept = logOf(dir).at(-1)?.pid ?? 0;
  await rt.stop(first.ref);
  expect(isGone(kept)).toBe(true);
  expect(await rt.state(first.ref)).toBe("idle");
  expect(listed).toEqual([first.ref]);
});

test("an ask's session holds its rules as standing instructions on every open, new or resumed, read fresh; a turn's session never gets them", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const heldOf = (rules: string) => ({
    content: [{ text: `${RULES_HEADING}\n\n${rules}`, type: "text" }],
    mode: "append",
  });
  const first = await rt.talk(
    { ...agentIn(), rules: "Brief one." },
    null,
    "[answer]",
    () => undefined
  );
  await first.ended;
  await rt.stop(first.ref);
  await rt.keep({ ...agentIn(), rules: "Brief two." }, first.ref);
  await rt.stop(first.ref);
  const turn = await rt.start(
    { ...agentIn(), rules: "Brief one." },
    "[answer]"
  );
  await turn.ended;
  const opens = logOf(dir).flatMap(
    (l) => (l.new ?? l.resume ?? []) as object[]
  );
  expect(
    opens.map((o) => (o as { systemPrompt?: unknown }).systemPrompt)
  ).toEqual([heldOf("Brief one."), heldOf("Brief two."), undefined]);
});

test("talk and keep racing open one process; a stopped kept session's old timer never drops the next one mid-answer; a ref switch while answering is refused", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir), LAUNCH_WITHIN_MS, 300);
  const first = await rt.talk(agentIn(), null, "[answer]", () => undefined);
  await first.ended;
  await rt.stop(first.ref);
  const [, run] = await Promise.all([
    rt.keep(agentIn(), first.ref),
    rt.talk(agentIn(), first.ref, "[hang]", () => undefined),
  ]);
  expect(logOf(dir).filter((l) => l.resume)).toHaveLength(1);
  await expect(rt.keep(agentIn(), "another-session")).rejects.toThrow(
    "is answering"
  );
  await Bun.sleep(600);
  expect(await rt.state(first.ref)).toBe("running");
  await rt.stop(first.ref);
  expect(await run.ended).toEqual({ ok: false, why: "cancelled" });
  expect(await rt.state(first.ref)).toBe("idle");
});

test("a stop while a send launches kills its adapter at once: the launch fails", async () => {
  const dir = made();
  const rt = acpRuntime(rowFor(dir));
  const launching = rt.send(agentIn("stall"), "fake-x", "[answer]");
  await untilAnswers(
    async () => isRunning(dir) || undefined,
    "the adapter starting",
    20_000,
    50
  );
  await rt.stop("fake-x");
  // Killed by the stop, not failed by the launch's own limit.
  await expect(launching).rejects.not.toThrow("did not answer within");
  await untilAnswers(
    async () => !isRunning(dir) || undefined,
    "the adapter ending",
    20_000,
    50
  );
});

test("PID telemetry write and removal failures do not prevent a process from starting or settling", async () => {
  const write = spyOn(fs, "writeFileSync").mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  const remove = spyOn(fs, "rmSync").mockImplementationOnce(() => {
    throw new Error("unlink failed");
  });
  try {
    const child = spawnFor(
      agentIn(),
      [process.execPath, "-e", "process.exit(0)"],
      {},
      openingOf()
    );
    await child.close();
    await child.exited;
    expect(child.child.exitCode).toBe(0);
    expect(write).toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
  } finally {
    write.mockRestore();
    remove.mockRestore();
  }
});
