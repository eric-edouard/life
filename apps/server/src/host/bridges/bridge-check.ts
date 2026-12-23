// A messaging network's bridge check (`bun life bridge`'s): whether its bridge can read now, the command that fixes it,
// and whether it is signed in. A check may take 10 s, so the integration read gets the last one
// found, refreshed in the background (`latestBridgeChecks`).

import { enabledSources, sourceOf } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { readWhatsappLink } from "../platform/whatsapp-link-health";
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
    return why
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
      text: `${n.name} bridge not answering: ${(error as Error).message}`,
    };
  }
}

/** Whether the source has an old text-only link beside its bridge (WhatsApp on Windows). */
export const isLinkedDevice = (d: Descriptor) => d.linked !== undefined;

/** Whether that old link still reads it: its check stands until its bridge is added and signed in. */
export const isReadByOldLink = (
  d: Descriptor,
  found: BridgeCheck | undefined
) => isLinkedDevice(d) && found !== undefined && found.isAdded !== true;

/** The old text-only link's check, once he linked it (`isLinkedDevice`). */
function linkedDeviceChecksOf(
  sources: readonly Descriptor[],
  link: ReturnType<typeof readWhatsappLink>
) {
  const checks = new Map<string, BridgeCheck>();
  const source = sources.find(isLinkedDevice);
  if (source === undefined || link === undefined) {
    return checks;
  }
  const text = {
    down: `${source.label} stopped answering.`,
    linked: "linked",
    signed_out: `${source.label} ended the link. Connect it again in Messaging.`,
  }[link];
  return checks.set(source.name, {
    ...(link === "signed_out" ? { needsSignIn: true as const } : {}),
    ok: link === "linked",
    signedIn: link !== "signed_out",
    text,
  });
}

/** Every network with something to check: its source is on, or its bridge is added. The options are a test's. */
export async function bridgeChecksNow({
  enabled = enabledSources(),
  isAdded = matrixService.isBridgeAdded,
  isLinked = matrixService.isBridgeLinked,
  readLink = readWhatsappLink,
}: {
  enabled?: readonly Descriptor[];
  isAdded?: (network: string) => boolean;
  isLinked?: (network: string) => boolean;
  readLink?: typeof readWhatsappLink;
} = {}): Promise<Map<string, BridgeCheck>> {
  const link = readLink();
  const linkChecks = linkedDeviceChecksOf(enabled, link);
  // A network the old link still reads is that link's until its bridge is signed in. An import alone is no link to check.
  const importedOnly = new Set<string>(
    enabled
      .filter((d) => isLinkedDevice(d) && !linkChecks.has(d.name))
      .map((d) => d.name)
  );
  // No old link, nothing to ask: a Mac's bridges are read once, by their own check.
  const linkCheckOf = (name: string) => {
    const old = linkChecks.get(name);
    return old === undefined ||
      isLinked(name) ||
      (link === "signed_out" && isAdded(name))
      ? undefined
      : old;
  };
  const checkOf = async (n: Network) =>
    linkCheckOf(n.name) ?? (await readBridgeCheck(n));
  const on = new Set(enabled.map((d) => d.name as string));
  const networks = NETWORKS.filter(
    (n) => isAdded(n.name) || (on.has(n.name) && !importedOnly.has(n.name))
  );
  const found = await Promise.all(
    networks.map(async (n) => ({
      // One network's failing check never freezes the others'.
      check: await checkOf(n).catch((error: unknown): BridgeCheck => ({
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

/** Drops the cached bridge state so the next integration read waits for a fresh check (after add, app keys, or sign-in). */
export function forgetBridgeChecks() {
  generation += 1;
  check = undefined;
  checkedAt = Number.NEGATIVE_INFINITY;
}

/**
 * Every network's bridge check as last found: the menu and setup read every 3 s and a check may take 10 s, so a stale
 * one starts a fresh one in the background (every 15 s at most). Only a process's first read (or after `forgetBridgeChecks`)
 * waits for one (10 s at most, once), so setup and menu bar see a just-linked bridge immediately.
 */
export async function latestBridgeChecks(): Promise<Map<string, BridgeCheck>> {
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
      .catch(() => undefined)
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
