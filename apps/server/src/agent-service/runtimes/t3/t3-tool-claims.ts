import { randomBytes } from "node:crypto";

import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { same } from "../../../core/secret";
import type { T3ToolDoor } from "./t3-tool-wire";
import { T3_TOOL_DOORS } from "./t3-tool-wire";
import type { T3Projection } from "./t3-wire";
import { T3Subagent, t3RowsOf } from "./t3-wire";

// Which turn's tools a thread's tool bridge may claim (the embedded T3's per-turn authority): T3 hands
// no turn identity to an MCP server and keeps a warm thread's MCP config between turns, so Life's two tool
// servers reach a T3 agent through a stdio bridge (`t3-tool-shim.ts`) that T3 configures once and starts afresh each
// time it loads a thread (`T3CODE_THREAD_ID` in its environment). Before each turn the runtime arms its thread with
// that turn's revocable credential (`session-tool-credentials.ts`); the bridge the turn's load starts claims it once
// per door, by the bridge secret only Life and T3's MCP settings hold, and keeps it for its life. Between turns the
// runtime unloads the thread (`provider-session.detach`), so the next turn's bridge is a new process; an old bridge
// that outlives its turn still holds the old, revoked credential and gets 401, never the new one. In memory only: a
// Life restart restarts T3 (its child) and every bridge with it.
//
// A thread the agent delegated to (T3's own `delegate_task`) is never armed: T3 makes it its parent's `subagent`
// (`lineage`) and gives it the parent's tool bridges under its own thread id. Its bridge claims through the armed
// thread its `subagent` lineage leads to, but never that turn's key: the agent tool server issues the child a key of
// its own, bound to the same turn and power and revoked with it (`issueChildTurnCredential`). A child is bound by
// T3's own record of the task (`subagents[]` of its parent: the child thread and the run that made it): only a child
// the armed turn's own T3 run made (or a child of such a child) claims; a child of an earlier run, or one whose lookup
// outlived its turn, gets nothing from a later turn. Anything T3 or the runtime can't answer refuses.

interface Child {
  claimed: Set<T3ToolDoor>;
  key: string;
}

interface Armed {
  agentId: string;
  /** Each delegated thread under this arming: its own key and the doors it claimed. */
  children: Map<string, Child>;
  claimed: Set<T3ToolDoor>;
  key: string;
}

/** A thread as a claim reads it in T3: its lineage, and the tasks it delegated (child thread, the run that made it). */
export interface T3ThreadRecord {
  parentThreadId: string | null;
  relationshipToParent: string | null;
  tasks: { childThreadId: string; runId: string }[];
}

/** What claims read beside the arming: T3's threads, and the T3 runs of the turn armed on a thread. */
export interface T3Reads {
  /** The runs of the live turn on thread `threadId` (the runtime's run followers: the one it started, then each a task's result woke); none before one is known. */
  armedRuns: (
    threadId: string
  ) => readonly string[] | Promise<readonly string[]>;
  thread: (threadId: string) => Promise<T3ThreadRecord | undefined>;
}

/** Thread `projection`'s record for claims (`T3ThreadRecord`); none without its lineage. Pure. */
export function t3ThreadRecordOf(
  projection: T3Projection
): T3ThreadRecord | undefined {
  const lineage = projection.thread?.lineage;
  return lineage
    ? {
        ...lineage,
        tasks: t3RowsOf(T3Subagent, projection.subagents ?? []).flatMap((t) =>
          t.childThreadId !== null && t.runId !== null
            ? [{ childThreadId: t.childThreadId, runId: t.runId }]
            : []
        ),
      }
    : undefined;
}

/** This process's bridge secret, written into T3's MCP settings at each launch. */
const BRIDGE_SECRET = randomBytes(32).toString("hex");
export const t3BridgeSecret = () => BRIDGE_SECRET;

/** Delegation deeper than this claims nothing. */
const MAX_DEPTH = 8;

const armed = new Map<string, Armed>();
let reads: T3Reads | undefined;

/** How claims read T3 (`T3Reads`): set once T3 is up, none while it is down. */
export function readT3With(r: T3Reads | undefined) {
  reads = r;
}

/** Arms thread `threadId` for one turn: agent `agentId`'s credential `key`, each door claimable once. Replaces any earlier arming. */
export function armT3Tools(threadId: string, agentId: string, key: string) {
  armed.set(threadId, {
    agentId,
    children: new Map(),
    claimed: new Set(),
    key,
  });
}

/** Disarms thread `threadId`: nothing more is claimed on it (a bridge that claimed keeps its credential, revoked apart). */
export function disarmT3Tools(threadId: string) {
  armed.delete(threadId);
}

/** What `read` answers, none when it fails (logged: the claim fails closed). */
async function readOrNone<T>(
  thread: string,
  read: () => T | Promise<T>
): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    log("agent-service.runtime", {
      thread,
      what: "t3.claim_read_failed",
      ...errorOf(error),
    });
    return undefined;
  }
}

/**
 * The arming of `armings` (taken as the lookup began) thread `threadId` was delegated under: its parent's T3 record
 * names it a task of the armed turn's own run, or of a thread itself delegated under that arming; none past
 * `MAX_DEPTH`, off a `subagent` lineage, or unread.
 */
async function readArming(
  armings: ReadonlyMap<string, Armed>,
  threadId: string
): Promise<{ arming: Armed; root: string } | undefined> {
  const r = reads;
  let child = threadId;
  for (let depth = 0; r !== undefined && depth < MAX_DEPTH; depth++) {
    const at = child;
    const own = await readOrNone(at, () => r.thread(at));
    const parent = own?.parentThreadId ?? undefined;
    if (own?.relationshipToParent !== "subagent" || parent === undefined) {
      return undefined;
    }
    const record = await readOrNone(parent, () => r.thread(parent));
    const task = record?.tasks.find((t) => t.childThreadId === at);
    if (task === undefined) {
      return undefined;
    }
    const arming = armings.get(parent);
    if (arming !== undefined) {
      const runs = await readOrNone(parent, () => r.armedRuns(parent));
      return runs?.includes(task.runId) ? { arming, root: parent } : undefined;
    }
    child = parent;
  }
  return undefined;
}

/**
 * Bridge `door`'s claim on thread `threadId` with `secret`: the armed agent and its credential, once per door per
 * arming; a delegated thread's own key from `issueChildKey` (given its live root turn's key; none once that turn is
 * revoked), once per door per child; none for a wrong secret, a thread neither armed nor delegated by the armed
 * turn's run, or a door already claimed (a second bridge never gets the turn).
 */
export async function claimT3Tools(
  threadId: string,
  door: string,
  secret: string,
  issueChildKey?: (turnKey: string) => string | undefined
): Promise<{ agentId: string; door: T3ToolDoor; key: string } | undefined> {
  const d = T3_TOOL_DOORS.find((x) => x === door);
  if (!same(secret, BRIDGE_SECRET) || d === undefined) {
    return undefined;
  }
  const own = armed.get(threadId);
  if (own) {
    if (own.claimed.has(d)) {
      return undefined;
    }
    own.claimed.add(d);
    return { agentId: own.agentId, door: d, key: own.key };
  }
  // The arming live as the lookup began, and still live after it: a root disarmed or re-armed meanwhile gives nothing.
  const found = await readArming(new Map(armed), threadId);
  const a = found === undefined ? undefined : armed.get(found.root);
  if (a === undefined || a !== found?.arming) {
    return undefined;
  }
  const known = a.children.get(threadId);
  const key = known?.key ?? issueChildKey?.(a.key);
  if (key === undefined || known?.claimed.has(d) === true) {
    return undefined;
  }
  const child = known ?? { claimed: new Set<T3ToolDoor>(), key };
  child.claimed.add(d);
  a.children.set(threadId, child);
  return { agentId: a.agentId, door: d, key };
}
