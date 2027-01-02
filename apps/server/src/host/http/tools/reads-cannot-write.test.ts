import { describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { LOG_DIR } from "../../../core/log";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../../core/paths";
import { WINDOWS } from "../../../core/platform";
import { chatRefOf } from "../../../memory/refs/refs";
import {
  ARGS,
  BEN,
  callTool,
  useMessagingToolsSetup,
} from "../../../test-data/messaging-tools-test-harness";
import { VOICE_URL } from "../../../voice-server/voice-server-call";
import {
  VOICE_CHILDREN,
  voicePathsHere,
  voiceStatus,
} from "../../processes/voice";
import { buildServer, CONNECTOR_TOOLS } from "../mcp";
import type { ConnectorTool } from "../mcp-tool";
import { capabilitiesAtConnector } from "../mcp-tool";

// Reads cannot write (`connector.server.write-allowlist`): every registered read, run once on the made-up data, changes
// nothing of his data dir and nothing of the state dir but what its definition declares (`effects`). State any call
// leaves (its log line, the memory index, the push-id key) is the state dir's own, named here.

/** State any call leaves, whoever reads: the call's log line, the memory index and its journal, the push-id key. */
const DERIVED: readonly string[] = [
  LOG_DIR,
  join(LIFE_STATE_DIR, "memory", "index.sqlite"),
  join(LIFE_STATE_DIR, "push-id.key"),
];

const GATE_MS = 120_000;
const HASH_LENGTH = 32;

/** An input for each read whose input `{}` does not parse: the run the gate makes. */
const EXAMPLES = new Map<string, Record<string, unknown>>([
  ["estimate_history", { from: "2026-01-01" }],
  ["fetch", { id: "obs_000000000001" }],
  ["read_area_page_by_area_or_project", { name: "Health" }],
  ["read_day", { date: "2026-12-01" }],
  ["read_hey_life_request_end", { lines: ["Hey Life, call Ana"] }],
  ["read_matter", { id: "mtr_madeup" }],
  ["read_events_since_cursor", { event: "requestForOwner.answered" }],
  ["read_observation", { id: "obs_000000000001" }],
  ["read_payments", { from: "2026-11-01" }],
  ["read_people_and_organization_pictures", { ids: ["0".repeat(HASH_LENGTH)] }],
  ["search", { query: "dinner" }],
  ["search_phone", { query: "dinner", tier: "fast" }],
]);

/** Messaging reads run through their own made-up sources (`callTool`); the chat page opened with its lease. */
const MESSAGING = new Map<string, Record<string, unknown>>([
  ...Object.entries(ARGS),
  [
    "read_messaging_chat_page",
    { chat: chatRefOf("whatsapp", BEN), watch: true },
  ],
  ["read_chat_notification", { chat: chatRefOf("whatsapp", BEN) }],
]);

/** One file as its size, mtime and digest. */
const fileStampOf = async (path: string): Promise<[string, string]> => {
  const [s, bytes] = await Promise.all([stat(path), readFile(path)]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return [path, `${s.size} ${s.mtimeMs} ${digest}`];
};

/** Every file under `dirs`, as path → its stamp. */
const stampOf = async (
  dirs: readonly string[]
): Promise<Map<string, string>> => {
  const listed = await Promise.all(
    dirs.map((dir) =>
      readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
    )
  );
  const files = listed
    .flat()
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
  return new Map(await Promise.all(files.map(fileStampOf)));
};

/** The paths a run changed outside what it may: `allowed` (its `effects`, then the derived state). */
const strayChangesOf = (
  before: Map<string, string>,
  after: Map<string, string>,
  allowed: readonly string[]
): string[] =>
  [...new Set([...before.keys(), ...after.keys()])]
    .filter((p) => before.get(p) !== after.get(p))
    .filter((p) => allowed.every((a) => p !== a && !p.startsWith(a)));

/** Runs read `t` once on `input` as its connector does, on his own token; a refusal is a run too. */
const runAtConnector = async (
  t: ConnectorTool,
  input: Parameters<ConnectorTool["run"]>[0]
): Promise<void> => {
  const server = buildServer();
  const caller = {
    can: capabilitiesAtConnector(server),
    reader: { clientId: "test", kind: "app" as const },
    report: (): undefined => undefined,
    server,
  };
  await t.run(input, caller).catch(() => undefined);
};

/** Runs read `t` once on its example (a refusal must write nothing either); false: no example parses. */
const hasRunOnce = async (t: ConnectorTool): Promise<boolean> => {
  const messaging = MESSAGING.get(t.name);
  if (messaging) {
    await callTool(t.name, messaging).catch(() => undefined);
    return true;
  }
  const parsed = t.input.safeParse(EXAMPLES.get(t.name) ?? {});
  if (parsed.success) {
    await runAtConnector(t, parsed.data);
  }
  return parsed.success;
};

/** What read `t` changed outside its `effects` when run once; a read with no example parsing is one finding. */
const strayOfRead = async (
  t: ConnectorTool,
  dirs: readonly string[]
): Promise<string[]> => {
  const before = await stampOf(dirs);
  if (!(await hasRunOnce(t))) {
    return ["no example input"];
  }
  return strayChangesOf(before, await stampOf(dirs), [
    ...(t.effects ?? []),
    ...DERIVED,
  ]);
};

const strayReadsOf = async (
  dirs: readonly string[]
): Promise<Record<string, string[]>> => {
  const reads = CONNECTOR_TOOLS.filter((x) => x.access === "read");
  const found: Record<string, string[]> = {};
  for (const t of reads) {
    const stray = await strayOfRead(t, dirs);
    if (stray.length > 0) {
      found[t.name] = stray;
    }
  }
  return found;
};

const stubExternalProbes = async (): Promise<{
  counts: {
    auth: number;
    launchctl: number;
    reachability: number;
    voiceHealth: number;
  };
  restore: () => void;
}> => {
  const proc = await import("../../../core/proc");
  const realExec = proc.exec;
  const realReadProgram = proc.readProgram;
  const realFetch = globalThis.fetch;
  const notKilled: Awaited<ReturnType<typeof proc.exec>>["killed"] =
    JSON.parse("null");
  const counts = { auth: 0, launchctl: 0, reachability: 0, voiceHealth: 0 };
  const programSpy = spyOn(proc, "readProgram").mockImplementation(
    (name: string): string =>
      name === "claude" ? "/stub/claude" : realReadProgram(name)
  );
  const execSpy = spyOn(proc, "exec").mockImplementation((cmd, opts) => {
    if (cmd[1] === "auth" && cmd[2] === "status") {
      counts.auth += 1;
      return Promise.resolve({
        code: 0,
        killed: notKilled,
        stderr: "",
        stdout: JSON.stringify({ loggedIn: true }),
        timedOut: false,
      });
    }
    if (cmd[0] === "launchctl" && cmd[1] === "print") {
      counts.launchctl += 1;
      return Promise.resolve({
        code: 1,
        killed: notKilled,
        stderr: "",
        stdout: "",
        timedOut: false,
      });
    }
    return realExec(cmd, opts);
  });
  const fetchImpl = Object.assign(
    (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1]
    ): ReturnType<typeof fetch> => {
      const url = input instanceof Request ? input.url : input.toString();
      if (init?.method === "HEAD" && url === "https://api.anthropic.com") {
        counts.reachability += 1;
        return Promise.resolve(new Response(undefined, { status: 200 }));
      }
      if (url === `${VOICE_URL}/health`) {
        counts.voiceHealth += 1;
        return Promise.resolve(Response.json({ ok: true }));
      }
      return realFetch(input, init);
    },
    { preconnect: realFetch.preconnect }
  );
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fetchImpl);
  return {
    counts,
    restore: (): void => {
      fetchSpy.mockRestore();
      execSpy.mockRestore();
      programSpy.mockRestore();
    },
  };
};

const strayOfOwnerVoiceProbe = async (
  dirs: readonly string[]
): Promise<string[]> => {
  const before = await stampOf(dirs);
  await voiceStatus(voicePathsHere(), true);
  return strayChangesOf(before, await stampOf(dirs), DERIVED);
};

describe("reads cannot write", () => {
  useMessagingToolsSetup();

  it(
    "reads-cannot-write: every registered read changes only its declared effects",
    async () => {
      const { counts, restore } = await stubExternalProbes();
      const dirs = [OWNER_DATA_DIR, LIFE_STATE_DIR];
      try {
        expect(await strayReadsOf(dirs)).toStrictEqual({});
        expect(await strayOfOwnerVoiceProbe(dirs)).toStrictEqual([]);
        expect(counts).toStrictEqual({
          // `read_integrations` calls `readAgentIntegrations()` for non-app callers, bypassing cache once (#7002).
          auth: 2,
          launchctl: WINDOWS ? 0 : VOICE_CHILDREN.length,
          reachability: 2,
          voiceHealth: 1,
        });
      } finally {
        restore();
      }
    },
    GATE_MS
  );

  it("reads-cannot-write rejects a read that writes outside its effects", () => {
    const leases = join(LIFE_STATE_DIR, "chat-leases.json");
    // `read_messaging_chat_page` with its `effects` emptied: its lease is a stray change.
    expect(
      strayChangesOf(new Map(), new Map([[leases, "2"]]), DERIVED)
    ).toStrictEqual([leases]);
    // A read appending to his memory: never allowed.
    const memory = join(OWNER_DATA_DIR, "memory", "x.jsonl");
    expect(
      strayChangesOf(new Map(), new Map([[memory, "1"]]), [leases, ...DERIVED])
    ).toStrictEqual([memory]);
  });
});
