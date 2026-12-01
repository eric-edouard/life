import { afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "../src/desk/runtimes/contract";
import type { Row } from "../src/desk/runtimes/runtime-rows";

// The ACP runtime against a made-up ACP agent (`fake-acp-agent.ts`), one case per rule the wait contract leans on.
// Nothing runs a real adapter.

let fakeAgent: Promise<string> | undefined;

/** The fake agent built once into one file (#1150): each case's spawn then starts at once, with no transpile under load. */
async function buildFakeAgent() {
  const outdir = mkdtempSync(join(tmpdir(), "life-acp-fake-"));
  afterAll(() => {
    rmSync(outdir, { force: true, recursive: true });
    fakeAgent = undefined;
  });
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "../src/desk/runtimes/fake-acp-agent.ts"),
    ],
    outdir,
    target: "bun",
  });
  if (!built.success) {
    throw new Error("the fake ACP agent did not build");
  }
  return built.outputs[0]?.path ?? "";
}

/** A row for the fake agent; its log is read by `logOf`. */
export const rowFor = (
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
  spawn: async (a) => {
    fakeAgent ??= buildFakeAgent();
    return {
      // `dir` on the command line: `pgrep -f dir` finds this test's adapters, whatever they logged.
      command: [process.execPath, await fakeAgent, dir],
      env: {
        FAKE_ACP_LOG: join(dir, "log.jsonl"),
        FAKE_ACP_SECRET: "t-made-up",
        ...(a.title === "stall" ? { FAKE_ACP_STALL: "1" } : {}),
        ...(a.title === "no-mode" ? { FAKE_ACP_NO_MODE: "1" } : {}),
      },
    };
  },
});

export const agentIn = (title = "Test"): Agent => ({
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

export const made = () => mkdtempSync(join(tmpdir(), "life-acp-"));
type Line = Record<string, unknown> & { pid: number };
export const logOf = (dir: string) =>
  readFileSync(join(dir, "log.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Line);
/** The kinds of line the fake agent logged, in order. */
export const kindsOf = (dir: string) =>
  logOf(dir).map((l) => Object.keys(l).find((k) => k !== "pid"));
/** Whether an adapter started with `dir` on its command line is still running. */
export const isRunning = (dir: string) =>
  Bun.spawnSync(["pgrep", "-f", dir]).exitCode === 0;
export const isGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
