import { mkdirSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import type {
  ComputerHandoff,
  ComputerHandoffAction,
  ComputerHandoffStep,
} from "../../memory/asks/computer-handoff";
import {
  COMPUTER_HANDOFFS,
  computerHandoffShownLine,
  computerHandoffsVersionOf,
  handoffSummaryOf,
  readComputerHandoff,
  readComputerHandoffs,
} from "../../memory/asks/computer-handoff";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { NETWORKS } from "../../sources/shared/networks";

// Writers and waiters for Life's desktop handoffs (`memory/asks/computer-handoff.ts`). Every mutation runs through
// `mutateHandoffs` under `COMPUTER_HANDOFFS_LOCK` so concurrent writers (gateway, watcher, Windows supervisor) never
// lose updates. Long polls and ack waiters watch the file directory as well as in-process notifications so writes from
// another process wake them promptly. Placing a step never opens an app, System Settings or a permission prompt; only
// an explicit click on this computer (`openComputerHandoffAction`) runs its action.

const COMPUTER_HANDOFFS_LOCK = `${COMPUTER_HANDOFFS}.lock`;
const DEFAULT_ACK_WAIT_MS = 2500;
const MAX_LONG_POLL_MS = 25_000;
const MENU_BAR_LIVE_MS = 60_000;
const CROSS_PROCESS_POLL_MS = 200;

let lastMenuBarSeenAt = 0;

export interface ComputerHandoffInput {
  action: ComputerHandoffAction;
  detail?: string;
  id: string;
  steps?: ComputerHandoffStep[];
  title: string;
}

export type ComputerHandoffPatch = Partial<
  Pick<ComputerHandoff, "action" | "detail" | "steps" | "title">
>;

const changeWaiters = new Set<() => void>();
const ackWaiters = new Map<string, Set<(handoff: ComputerHandoff) => void>>();

const notifyChange = (): void => {
  const waiting = [...changeWaiters];
  changeWaiters.clear();
  for (const wake of waiting) {
    wake();
  }
};

const notifyAck = (handoff: ComputerHandoff): void => {
  const waiters = ackWaiters.get(handoff.id);
  if (waiters === undefined) {
    return;
  }
  ackWaiters.delete(handoff.id);
  for (const wake of waiters) {
    wake(handoff);
  }
};

/**
 * One locked read-modify-write door for `COMPUTER_HANDOFFS` across every Life process. `timeoutMs` 0 tries the lock
 * once and throws `SyncLockTimeout` when it is busy (`withSyncLock`): the Windows supervisor's loop never waits.
 */
function mutateHandoffs<T>(
  mutate: (current: ComputerHandoff[]) => {
    changed: boolean;
    next: ComputerHandoff[];
    result: T;
  },
  timeoutMs?: number
): T {
  return withSyncLock(
    COMPUTER_HANDOFFS_LOCK,
    () => {
      const current = readComputerHandoffs();
      const { changed, next, result } = mutate(current);
      if (changed) {
        writeJson(COMPUTER_HANDOFFS, next);
        notifyChange();
      }
      return result;
    },
    undefined,
    timeoutMs
  );
}

/** Watches `COMPUTER_HANDOFFS` for cross-process changes until the returned cleanup runs. */
function watchHandoffsFile(onMaybeChanged: () => void): () => void {
  const dir = dirname(COMPUTER_HANDOFFS);
  const file = basename(COMPUTER_HANDOFFS);
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    watcher = watch(dir, (_event, name) => {
      if (name === null || name === undefined || name === file) {
        onMaybeChanged();
      }
    });
    watcher.unref?.();
  } catch {
    watcher = undefined;
  }
  const poll = setInterval(onMaybeChanged, CROSS_PROCESS_POLL_MS);
  poll.unref?.();
  return () => {
    clearInterval(poll);
    watcher?.close();
  };
}

/**
 * Places (or refreshes) a step on this computer. Resets `acknowledgedAt` to null so the desktop UI confirms it holds
 * the updated step. Opens no app, prompt or System Settings pane.
 */
export function putComputerHandoff(
  input: ComputerHandoffInput,
  now = clock()
): ComputerHandoff {
  const entry: ComputerHandoff = {
    acknowledgedAt: null,
    action: input.action,
    ...(input.detail !== undefined && input.detail !== ""
      ? { detail: input.detail }
      : {}),
    id: input.id,
    requestedAt: now.toISOString(),
    ...(input.steps !== undefined && input.steps.length > 0
      ? { steps: input.steps }
      : {}),
    title: input.title,
  };
  return mutateHandoffs((current) => ({
    changed: true,
    next: [entry, ...current.filter((h) => h.id !== input.id)],
    result: entry,
  }));
}

/**
 * Updates an active handoff's live steps, detail, title, or action in place while preserving its `acknowledgedAt` and
 * `requestedAt`. Writes nothing when unchanged; returns the updated entry or undefined when absent.
 */
export function updateComputerHandoff(
  id: string,
  patch: ComputerHandoffPatch
): ComputerHandoff | undefined {
  return mutateHandoffs((current) => {
    const idx = current.findIndex((h) => h.id === id);
    if (idx < 0) {
      return { changed: false, next: current, result: undefined };
    }
    const existing = current[idx] as ComputerHandoff;
    const nextDetail =
      patch.detail === undefined ? existing.detail : patch.detail || undefined;
    const nextSteps =
      patch.steps === undefined
        ? existing.steps
        : patch.steps.length > 0
          ? patch.steps
          : undefined;
    const updated: ComputerHandoff = {
      acknowledgedAt: existing.acknowledgedAt,
      action: patch.action ?? existing.action,
      ...(nextDetail === undefined ? {} : { detail: nextDetail }),
      id: existing.id,
      requestedAt: existing.requestedAt,
      ...(nextSteps === undefined ? {} : { steps: nextSteps }),
      title: patch.title ?? existing.title,
    };
    if (isDeepStrictEqual(existing, updated)) {
      return { changed: false, next: current, result: existing };
    }
    const next = [...current];
    next[idx] = updated;
    return { changed: true, next, result: updated };
  });
}

/**
 * Marks the named handoffs acknowledged by Life's menu bar / tray and wakes any in-flight phone answer waiting for
 * confirmation. Returns the acknowledged entries. `timeoutMs` as `mutateHandoffs`'.
 */
export function acknowledgeComputerHandoffs(
  ids: readonly string[],
  now = clock(),
  timeoutMs?: number
): ComputerHandoff[] {
  if (ids.length === 0) {
    return [];
  }
  const wanted = new Set(ids);
  const at = now.toISOString();
  const acknowledged = mutateHandoffs((current) => {
    const out: ComputerHandoff[] = [];
    let changed = false;
    const next: ComputerHandoff[] = [];
    for (const h of current) {
      if (!wanted.has(h.id)) {
        next.push(h);
        continue;
      }
      if (h.acknowledgedAt !== null) {
        out.push(h);
        next.push(h);
        continue;
      }
      changed = true;
      const updated: ComputerHandoff = { ...h, acknowledgedAt: at };
      out.push(updated);
      next.push(updated);
    }
    return { changed, next, result: out };
  }, timeoutMs);
  for (const h of acknowledged) {
    notifyAck(h);
  }
  return acknowledged;
}

/** Removes a completed, stale or dismissed handoff from this computer. */
export function clearComputerHandoff(id: string): boolean {
  return clearComputerHandoffs([id]) > 0;
}

/** Removes all named handoffs under a single lock acquisition; returns how many were cleared. `timeoutMs` as `mutateHandoffs`'. */
export function clearComputerHandoffs(
  ids: readonly string[],
  timeoutMs?: number
): number {
  if (ids.length === 0) {
    return 0;
  }
  const remove = new Set(ids);
  return mutateHandoffs((current) => {
    const next = current.filter((h) => !remove.has(h.id));
    const cleared = current.length - next.length;
    return { changed: cleared > 0, next, result: cleared };
  }, timeoutMs);
}

/**
 * Waits up to `waitMs` for this computer's menu bar / tray to acknowledge `id` (in-process or cross-process).
 * Resolves immediately if already acknowledged, or returns the latest stored entry when `waitMs` elapses. Never throws.
 */
export function waitForComputerHandoffAck(
  id: string,
  waitMs = DEFAULT_ACK_WAIT_MS
): Promise<ComputerHandoff | undefined> {
  const current = readComputerHandoff(id);
  if (current === undefined || current.acknowledgedAt !== null || waitMs <= 0) {
    return Promise.resolve(current);
  }
  return new Promise((resolve) => {
    let settled = false;
    const settle = (handoff: ComputerHandoff | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      stopWatch();
      const set = ackWaiters.get(id);
      set?.delete(onAck);
      if (set?.size === 0) {
        ackWaiters.delete(id);
      }
      resolve(handoff);
    };
    const onAck = (handoff: ComputerHandoff) => settle(handoff);
    const waiters = ackWaiters.get(id) ?? new Set();
    waiters.add(onAck);
    ackWaiters.set(id, waiters);
    const stopWatch = watchHandoffsFile(() => {
      const latest = readComputerHandoff(id);
      if (latest === undefined || latest.acknowledgedAt !== null) {
        settle(latest);
      }
    });
    const timer = setTimeout(() => settle(readComputerHandoff(id)), waitMs);
  });
}

/** Records that a desktop menu bar / tray just connected or polled for handoffs. */
export const noteMenuBarLive = (nowMs = clock().getTime()): void => {
  lastMenuBarSeenAt = nowMs;
};

/** Whether a desktop menu bar / tray has polled recently enough to acknowledge a handoff live. */
const isMenuBarLive = (nowMs = clock().getTime()): boolean =>
  changeWaiters.size > 0 ||
  (lastMenuBarSeenAt > 0 && nowMs - lastMenuBarSeenAt < MENU_BAR_LIVE_MS);

/** Places a handoff on this computer and briefly awaits acknowledgement when the desktop UI is active. */
export async function placeComputerHandoff(
  input: ComputerHandoffInput,
  { now = clock(), waitMs }: { now?: Date; waitMs?: number } = {}
): Promise<ComputerHandoff> {
  const placed = putComputerHandoff(input, now);
  const effectiveWait =
    waitMs ?? (isMenuBarLive(now.getTime()) ? DEFAULT_ACK_WAIT_MS : 0);
  return (await waitForComputerHandoffAck(placed.id, effectiveWait)) ?? placed;
}

/**
 * Reads the current handoffs for `GET /status/handoffs`. When `after` matches the current version and `waitMs > 0`,
 * holds the response up to `MAX_LONG_POLL_MS` until a handoff changes (in-process or from another process) or `signal` aborts.
 */
export async function readComputerHandoffsReply(
  after?: string,
  waitMs = 0,
  signal?: AbortSignal
): Promise<{ handoffs: ComputerHandoff[]; version: string }> {
  noteMenuBarLive();
  const snapshot = () => {
    const handoffs = readComputerHandoffs();
    return { handoffs, version: computerHandoffsVersionOf(handoffs) };
  };
  const first = snapshot();
  const clampedWait = Math.min(Math.max(0, waitMs), MAX_LONG_POLL_MS);
  if (
    after === undefined ||
    after !== first.version ||
    clampedWait === 0 ||
    signal?.aborted === true
  ) {
    return first;
  }
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      stopWatch();
      changeWaiters.delete(finish);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    changeWaiters.add(finish);
    signal?.addEventListener("abort", finish, { once: true });
    const stopWatch = watchHandoffsFile(() => {
      if (snapshot().version !== first.version) {
        finish();
      }
    });
    const timer = setTimeout(finish, clampedWait);
  });
  return snapshot();
}

/** Puts a sign-in or setup fix ask on this computer (never opening apps on its own) and returns its acknowledgement state. */
export async function showFixOnComputer(c: RequestForOwner) {
  const networkPrefix = ["fix:signed-out/", "fix:not-linked/"].find((p) =>
    c.ref.startsWith(p)
  );
  const network =
    networkPrefix === undefined ? undefined : c.ref.slice(networkPrefix.length);
  const label =
    (network === undefined
      ? undefined
      : (NETWORKS.find((n) => n.name === network)?.label ?? network)) ??
    c.title;
  const placed = await placeComputerHandoff({
    action:
      network === undefined
        ? { kind: "none" }
        : { kind: "network-sign-in", label, network },
    detail: c.context ?? undefined,
    id: c.ref,
    title: c.title,
  });
  const computerHandoff = handoffSummaryOf(placed);
  return {
    at: clock().toISOString(),
    computerHandoff,
    kind: "done-seen" as const,
    line:
      computerHandoff.state === "shown"
        ? computerHandoffShownLine()
        : "Waiting for your computer…",
    state: "not_found" as const,
  };
}
