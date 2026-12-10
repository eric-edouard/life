import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { LOG_DIR } from "../../../core/log";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../../core/paths";
import { chatRefOf } from "../../../memory/refs/refs";
import {
  ARGS,
  BEN,
  callTool,
  useMessagingToolsSetup,
} from "../../../test-data/messaging-tools-test-harness";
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

/** How long one read may run before the gate stamps again (one that waits on a model or a server). */
const RUN_MS = 3000;
const GATE_MS = 120_000;
const HASH_LENGTH = 32;

/** An input for each read whose input `{}` does not parse: the run the gate makes. */
const EXAMPLES = new Map<string, Record<string, unknown>>([
  ["fetch", { id: "obs_000000000001" }],
  ["read_area_page", { name: "Health" }],
  ["read_day", { date: "2026-12-01" }],
  ["read_matter", { id: "mtr_madeup" }],
  ["read_new_events", { event: "decision.answered" }],
  ["read_observation", { id: "obs_000000000001" }],
  ["read_payments", { from: "2026-11-01" }],
  ["read_person_pictures", { ids: ["0".repeat(HASH_LENGTH)] }],
  ["search", { query: "dinner" }],
]);

/** Messaging reads run through their own made-up sources (`callTool`); the chat page opened with its lease. */
const MESSAGING = new Map<string, Record<string, unknown>>([
  ...Object.entries(ARGS),
  ["read_chat_page", { chat: chatRefOf("whatsapp", BEN), watch: true }],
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
  await Promise.race([
    t.run(input, caller).catch(() => undefined),
    Bun.sleep(RUN_MS),
  ]);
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

describe("reads cannot write", () => {
  useMessagingToolsSetup();

  it(
    "reads-cannot-write: every registered read changes only its declared effects",
    async () => {
      const dirs = [OWNER_DATA_DIR, LIFE_STATE_DIR];
      const reads = CONNECTOR_TOOLS.filter((x) => x.access === "read");
      const found: Record<string, string[]> = {};
      for (const t of reads) {
        // biome-ignore lint/performance/noAwaitInLoops: one read at a time, each stamped before and after
        const stray = await strayOfRead(t, dirs);
        if (stray.length > 0) {
          found[t.name] = stray;
        }
      }
      expect(found).toStrictEqual({});
    },
    GATE_MS
  );

  it("reads-cannot-write rejects a read that writes outside its effects", () => {
    const leases = join(LIFE_STATE_DIR, "chat-leases.json");
    // `read_chat_page` with its `effects` emptied: its lease is a stray change.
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
