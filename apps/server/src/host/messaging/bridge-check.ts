// A messaging network's bridge check (`bun life bridge`'s): whether its bridge can read now, the command that fixes it,
// and whether it is signed in. A check may take 10 s, so the integration read gets the last one
// found, refreshed in the background (`latestBridgeChecks`).

import { enabledSources } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { needsAppKeys } from "./app-keys";

/** Whether a network's bridge can be reconnected from his phone without browser cookies or entering a password there. */
export const canReconnectFromPhone = (
  n: Network,
  hasSavedForm: (name: string) => boolean = matrixService.hasRememberedForm
): boolean => {
  if (n.loginFlow === "qr" || n.fallbackLoginFlow === "phone") {
    return true;
  }
  return n.remembersForm !== undefined && hasSavedForm(n.name);
};

/**
 * One network's bridge, as last checked: what it found, the command that fixes it, whether it waits on his keys or a
 * sign-in (`needsSignIn`), whether it can reconnect from his phone (`canReconnectFromPhone`), and whether he is signed
 * in (its bridge has an active login); none when the check itself failed.
 */
interface BridgeCheck {
  canReconnectFromPhone?: true;
  command?: string;
  isAdded?: true;
  needsKeys?: true;
  needsSignIn?: true;
  neverLinked?: true;
  ok: boolean;
  signedIn?: boolean;
  text: string;
}

/**
 * Whether a network's bridge can read now: none needed for a network its own app is read from, its keys first when it
 * has app keys pending, then its bridge's live login check.
 */
export async function readBridgeCheck(
  n: Network
): Promise<BridgeCheck | undefined> {
  // A network its own app is read from (WhatsApp) has a bridge only for sending: no bridge or never linked is no problem.
  if (n.readByItsApp && !matrixService.isBridgeAdded(n.name)) {
    return;
  }
  const check = await readLiveBridgeCheck(n);
  if (n.readByItsApp && check.neverLinked) {
    return;
  }
  return check;
}

/** What a network's bridge says now; the CLI's words go to `command`, alone. */
async function readLiveBridgeCheck(n: Network): Promise<BridgeCheck> {
  if (!matrixService.isBridgeAdded(n.name)) {
    return {
      command: `bun life bridge add ${n.name}`,
      needsSignIn: true,
      ok: false,
      signedIn: false,
      text: "no bridge",
    };
  }
  if (!matrixService.isBridgeLinked(n.name) && (await needsAppKeys(n))) {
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
    const signIn = matrixService.signInOf(logins);
    const needsSignIn = signIn !== undefined;
    const why = matrixService.bridgeBlockOf(n.name, logins);
    return why
      ? {
          ...(needsSignIn && canReconnectFromPhone(n)
            ? { canReconnectFromPhone: true as const }
            : {}),
          isAdded: true,
          ...(needsSignIn ? { needsSignIn: true as const } : {}),
          ...(signIn === "never-linked" ? { neverLinked: true as const } : {}),
          ok: false,
          signedIn: logins.length > 0 && !needsSignIn,
          text: why,
        }
      : { isAdded: true, ok: true, signedIn: true, text: "bridge running" };
  } catch (e) {
    return {
      isAdded: true,
      ok: false,
      signedIn: matrixService.isBridgeLinked(n.name),
      text: `${n.name} bridge not answering: ${(e as Error).message}`,
    };
  }
}

/** Every network with something to check: its source is on, or its bridge is added. */
async function bridgeChecksNow() {
  const on = new Set(enabledSources().map((d) => d.name as string));
  const networks = NETWORKS.filter(
    (n) => on.has(n.name) || matrixService.isBridgeAdded(n.name)
  );
  const found = await Promise.all(
    networks.map(async (n) => ({
      // One network's failing check never freezes the others'.
      check: await readBridgeCheck(n).catch((e): BridgeCheck => ({
        ok: false,
        text: (e as Error).message,
      })),
      name: n.name,
    }))
  );
  return new Map(
    found.flatMap((f) =>
      f.check ? [[f.name, f.check] as [string, BridgeCheck]] : []
    )
  );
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
