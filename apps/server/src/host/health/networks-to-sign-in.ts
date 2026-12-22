import { statSync } from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import { writePrivate } from "../../core/secret";
import { settings } from "../../core/settings";
import type { SignIn } from "../../memory/owner-requests/fix-owner-requests";
import type { MatrixLogin as Login } from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";

const { BRIDGES, isBridgeAdded, readLogins, readPin, signInOf } = matrixService;

// The networks he must sign in: the watcher asks each bridge and stores the answer, and every process reads only that.
// Memory makes their fix asks from it (`fixesNow`).

/** The bridges are asked at most this often: the watcher's minute comes every minute. */
const BRIDGES_EVERY = 5 * MIN;

/** The networks he must sign in, as the watcher last read them (`recordSignIns`): a restart keeps them. */
const SIGN_INS = join(BRIDGES, "sign-ins.json");
const readStoredSignIns = () => readJson<SignIn[]>(SIGN_INS) ?? [];
const writeSignIns = (signIns: readonly SignIn[]) =>
  writePrivate(SIGN_INS, JSON.stringify(signIns));

/** He just linked or removed network `name` (`afterLinked`, its removal): its card leaves at once, before the next read. */
export const forgetSignIn = (name: string) =>
  writeSignIns(readStoredSignIns().filter((s) => s.name !== name));

/**
 * The networks he must sign in after one read of each added bridge (`logins`, undefined when it could not be read):
 * a failed read keeps that network's last good sign-in (`last`), never a change (Nod's last verified read). Pure.
 */
export const signInsOf = (
  last: readonly SignIn[],
  reads: readonly { label: string; logins?: Login[]; name: string }[]
): SignIn[] =>
  reads.flatMap(({ label, logins, name }) => {
    if (!logins) {
      return last.filter((s) => s.name === name);
    }
    const state = signInOf(logins);
    return state ? [{ label, name, state }] : [];
  });

const ownArchiveNetworks = new Set<string>(
  NETWORKS.filter((n: Network) => n.hasOwnArchive === true).map((n) => n.name)
);

const wantsSignIn = ({ name }: { name: string }) =>
  !ownArchiveNetworks.has(name) ||
  (settings().sources as readonly string[]).includes(name);

let readAt = 0;

/**
 * The watcher's minute, its one caller: each added bridge read at most every 5 minutes, and the networks he must sign in
 * stored (`signInsOf` over the stored ones), so a failed read, even the first after a restart, hides no card.
 */
export async function recordSignIns() {
  const now = clock().getTime();
  if (now - readAt < BRIDGES_EVERY) {
    return;
  }
  readAt = now;
  const before = statSync(SIGN_INS, { throwIfNoEntry: false })?.mtimeMs;
  const asked = NETWORKS.filter((n) => wantsSignIn(n) && isBridgeAdded(n.name));
  const answers = await Promise.allSettled(
    asked.map(async (n) => await readLogins(n.name))
  );
  const reads = asked.map(({ label, name }, at) => {
    const answer = answers[at];
    return {
      label,
      logins: answer?.status === "fulfilled" ? answer.value : undefined,
      name,
    };
  });
  // He linked or removed one meanwhile (`forgetSignIn`): these reads may predate it; the next ones won't.
  if (statSync(SIGN_INS, { throwIfNoEntry: false })?.mtimeMs !== before) {
    readAt = 0;
    return;
  }
  writeSignIns(signInsOf(readStoredSignIns(), reads));
}

/**
 * Each signed-out network with the PIN the watcher got for it, read now: a PIN lasts 2 minutes, less than the bridges'
 * read here (`BRIDGES_EVERY`), so a network with one is signed out even before that read sees it.
 */
export function withPins(signIns: readonly SignIn[]): SignIn[] {
  const pinned = NETWORKS.filter(
    (n) =>
      (readPin(n.name) ?? "") !== "" && !signIns.some((s) => s.name === n.name)
  ).map((n): SignIn => ({ label: n.label, name: n.name, state: "signed-out" }));
  return [...signIns, ...pinned].map((s) =>
    s.state === "signed-out" ? { ...s, pin: readPin(s.name) } : s
  );
}

/** The networks he must sign in now, for his fix asks: the ones the watcher stored, each with the PIN of a sign-in it started. */
export const readSignIns = () =>
  withPins(readStoredSignIns()).filter(wantsSignIn);
