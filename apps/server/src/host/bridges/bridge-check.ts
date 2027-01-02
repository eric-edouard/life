// A messaging network's bridge check (`bun life bridge`'s): whether its bridge can read now, the command that fixes it,
// and whether it is signed in. A check may take 10 s, so the integration read gets the last one
// found, refreshed in the background (`latestBridgeChecks`).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { forgetCached } from "../../core/cached";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { enabledSources, sourceOf } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { carriedAppKeys, carriedKeysFor, pendingAppKeys } from "./app-keys";

/**
 * One network's bridge, as last checked: what it found, the command that fixes it, whether it waits on his keys or a
 * sign-in (`needsSignIn`), whether it can reconnect from his phone (`canReconnectFromPhone`), and whether he is signed
 * in (its bridge has an active login); none when the check itself failed.
 */
export interface BridgeCheck {
  canReconnectFromPhone?: true;
  command?: string;
  isAdded?: true;
  needsKeys?: true;
  needsSignIn?: true;
  ok: boolean;
  signedIn?: boolean;
  text: string;
}

/** What a network's bridge says now; the CLI's words go to `command`, alone. */
export async function readBridgeCheck(
  n: Network,
  readKeys = { carried: carriedAppKeys, pending: pendingAppKeys }
): Promise<BridgeCheck> {
  if (!matrixService.isBridgeAdded(n.name)) {
    return {
      command: `bun life bridge add ${n.name}`,
      needsSignIn: true,
      ok: false,
      signedIn: false,
      text: n.hasOwnArchive
        ? `Link ${n.label} in Messaging on your computer.`
        : "no bridge",
    };
  }
  const pending = matrixService.isBridgeLinked(n.name)
    ? []
    : await readKeys.pending(n);
  // Its sign-in puts Life's own keys in first (`bringUpBridge`), from his phone too.
  if (carriedKeysFor(n, pending, readKeys.carried)) {
    return {
      canReconnectFromPhone: true,
      command: `bun life bridge link ${n.name}`,
      isAdded: true,
      needsSignIn: true,
      ok: false,
      signedIn: false,
      text: "not signed in",
    };
  }
  if (pending.length > 0) {
    return {
      command: `bun life bridge link ${n.name}`,
      isAdded: true,
      needsKeys: true,
      needsSignIn: true,
      ok: false,
      signedIn: false,
      text: "needs your app keys",
    };
  }
  try {
    const logins = await matrixService.readLogins(n.name);
    const needsSignIn = matrixService.signInOf(logins) !== undefined;
    const why =
      matrixService.bridgeBlockOf(n.name, logins) ??
      sourceOf(n.name).store?.captureIssue?.();
    return why !== undefined && why !== ""
      ? {
          // An added bridge past its keys that needs signing in: every network's sign-in runs from his phone.
          ...(needsSignIn ? { canReconnectFromPhone: true as const } : {}),
          isAdded: true,
          ...(needsSignIn ? { needsSignIn: true as const } : {}),
          ok: false,
          signedIn: logins.length > 0 && !needsSignIn,
          text: why,
        }
      : { isAdded: true, ok: true, signedIn: true, text: "bridge running" };
  } catch (error) {
    return {
      isAdded: true,
      ok: false,
      // A failed check is not evidence that the owner needs to sign in.
      ...(matrixService.isBridgeLinked(n.name) ? { signedIn: true } : {}),
      text: `${n.name} bridge not answering: ${errorOf(error).error}`,
    };
  }
}

/** Every network with something to check: its source is on, or its bridge is added. The options are a test's. */
export async function bridgeChecksNow({
  enabled = enabledSources(),
  isAdded = matrixService.isBridgeAdded,
}: {
  enabled?: readonly Descriptor[];
  isAdded?: (network: string) => boolean;
} = {}): Promise<Map<string, BridgeCheck>> {
  const on = new Set(enabled.map((d) => d.name));
  const networks = NETWORKS.filter((n) => isAdded(n.name) || on.has(n.name));
  const found = await Promise.all(
    networks.map(async (n) => ({
      // One network's failing check never freezes the others'.
      check: await readBridgeCheck(n).catch((error: unknown): BridgeCheck => ({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      })),
      name: n.name,
    }))
  );
  return new Map(found.map(({ name, check }) => [name, check] as const));
}

let bridges = new Map<string, BridgeCheck>();
let checkedAt = Number.NEGATIVE_INFINITY;
let check: Promise<void> | undefined;
let generation = 0;
const forgetListeners = new Set<() => void>();
const BRIDGE_LINK_STAMP = join(LIFE_STATE_DIR, "bridge-linked.stamp");
let lastSeenStamp: string | undefined;

/** Subscribes `listener` to run immediately whenever `forgetBridgeChecks()` invalidates bridge state. */
export function onBridgeChecksForgotten(listener: () => void): () => void {
  forgetListeners.add(listener);
  return () => {
    forgetListeners.delete(listener);
  };
}

/** Records a cross-process bridge-link timestamp so running gateway/overview processes drop stale caches at once. */
export function markBridgeLinkedStamp(stampPath = BRIDGE_LINK_STAMP): void {
  try {
    mkdirSync(dirname(stampPath), { recursive: true });
    const value = `${clock().getTime()}-${Math.random().toString(36).slice(2, 8)}`;
    writeFileSync(stampPath, value, "utf8");
    if (stampPath === BRIDGE_LINK_STAMP) {
      lastSeenStamp = value;
    }
  } catch {
    // Non-fatal: in-process invalidation still ran via `forgetBridgeChecks`.
  }
}

/** Checks whether another process (such as `bun life bridge link`) linked a bridge since our last read. */
export function syncBridgeLinkStamp(stampPath = BRIDGE_LINK_STAMP): boolean {
  try {
    const value = readFileSync(stampPath, "utf8").trim();
    if (value !== "" && value !== lastSeenStamp) {
      lastSeenStamp = value;
      forgetCached("integration mac");
      forgetBridgeChecks();
      return true;
    }
  } catch {
    // No cross-process link stamp yet.
  }
  return false;
}

/** Drops the cached bridge state so the next integration read waits for a fresh check (after add, app keys, or sign-in). */
export function forgetBridgeChecks() {
  generation += 1;
  check = undefined;
  checkedAt = Number.NEGATIVE_INFINITY;
  for (const listener of forgetListeners) {
    listener();
  }
}

/**
 * Every network's bridge check as last found: the menu and setup read every 3 s and a check may take 10 s, so a stale
 * one starts a fresh one in the background (every 15 s at most). Only a process's first read (or after `forgetBridgeChecks`)
 * waits for one (10 s at most, once), so setup and menu bar see a just-linked bridge immediately.
 */
export async function latestBridgeChecks(): Promise<Map<string, BridgeCheck>> {
  syncBridgeLinkStamp();
  if (!check && performance.now() - checkedAt > 15_000) {
    const started = generation;
    // In a promise from the start: a check that throws at once never stops the snapshot or the next look.
    check = Promise.resolve()
      .then(() => bridgeChecksNow())
      .then((m) => {
        if (generation === started) {
          bridges = m;
          checkedAt = performance.now();
        }
      })
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "bridge.check" });
      })
      .finally(() => {
        if (generation === started) {
          check = undefined;
        }
      });
  }
  if (checkedAt === Number.NEGATIVE_INFINITY) {
    await check;
  }
  return bridges;
}
