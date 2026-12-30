import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SIGN_IN_FILES } from "../../core/paths";
import { notDone } from "../../core/refused";
import { deletionsNow } from "../../memory/corrections/corrections";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { isSignedInBy } from "../../memory/owner-requests/requests-for-owner";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import type {
  BrowserProfileRecord,
  ProfileLease,
} from "../platform/browser-profiles";
import { BrowserProfileStore } from "../platform/browser-profiles";
import type { OpRunner, SignInMatch } from "./one-password-op";
import { defaultOpRunner, scrubOpText } from "./one-password-op";
import type { OnePasswordStatus } from "./one-password-vault";
import {
  connectOnePassword,
  disconnectOnePassword,
  fetchOnePasswordLogin,
  listOnePasswordMatchesForOrigin,
  onePasswordGeneration,
} from "./one-password-vault";
import type { ShownPage, SiteAct } from "./signed-in-page";
import {
  actOnSite,
  fetchOnSite,
  isOnOrigin,
  OffSite,
  openOnSite,
  readShown,
} from "./signed-in-page";
import type { SiteSession, SiteSignInResult } from "./site-sign-in";
import { signInOnSite } from "./site-sign-in";

// His sign-in from his card's own form (his ruling D1 of 17 Dec 2026): his password comes over the Mac link to
// `POST /sign-in` and goes only to Life's sign-in browser for the card's exact site (`signInOnSite`), never a record, a
// log or a model. One sign-in per card at a time. His card is answered with its `signsIn` option only once the site
// showed him signed in, on the version his form showed; a refused password, an unknown page or a code asked leave the card
// open for his next try. The signed-in browser stays in this process for the card's task until its deadline, and is
// forgotten the moment it closes; his Undo, or a card no longer open, closes it. The asking worker's reads of that site
// (`readSignedInSite`, by the agent tool server over the local route `POST /sign-in/use`) check the card again here.

/** His form's sign-in: the card, its version as his form showed it, his account if he changed it, his password. */
interface SignInByHisWord {
  account?: string | undefined;
  cardVersion: string;
  password: string;
  ref: string;
  /** Opt-in: keep a retained browser profile on this computer after sign-in (default `false` = one-time). */
  staySignedIn?: boolean | undefined;
}

/** His one-use code for a sign-in waiting on one. */
interface CodeByHisWord {
  code: string;
  ref: string;
}

/** His tap on a saved 1Password login for card `ref`. */
interface OnePasswordSignInByHisWord {
  cardVersion: string;
  itemId: string;
  itemVersion: string;
  ref: string;
  /** Opt-in: keep a retained browser profile on this computer after sign-in (default `false` = one-time). */
  staySignedIn?: boolean | undefined;
  vaultId: string;
}

/** How a sign-in session began: his card's own form, or a saved login from 1Password. */
type SignInSource = "1password" | "form";

/** Cards whose sign-in is running now: a second submit waits for the first's outcome. */
const running = new Set<string>();
/** Default store for explicitly opted-in retained browser profiles (`LIFE_STATE_DIR/browser-profiles/`). */
const profileStore = new BrowserProfileStore();

/** A signed-in (or code-waiting) browser, with the card's version and how it began. */
interface HeldSession {
  cardVersion: string;
  connectionGeneration?: number | undefined;
  session: SiteSession;
  source: SignInSource;
  state: "codeNeeded" | "signedIn";
}
/** Signed-in (or code-waiting) browsers, by card; one leaves the moment its browser closes. */
const sessions = new Map<string, HeldSession>();

/** Cards whose browser a worker is using now: one use at a time. */
const using = new Set<string>();

/** Deletes card `ref`'s saved files, or every card's with none. */
const forgetSignInFiles = async (ref?: string): Promise<void> => {
  await rm(ref === undefined ? SIGN_IN_FILES : join(SIGN_IN_FILES, ref), {
    force: true,
    recursive: true,
  });
};

/** Closes and forgets card `ref`'s browser, if any: his Undo of a sign-in, or a sign-in that came to nothing. */
const closeSignInSession = async (
  ref: string,
  options: { revokeNewRetention?: boolean } = {}
): Promise<void> => {
  const held = sessions.get(ref);
  sessions.delete(ref);
  await held?.session.close();
  if (options.revokeNewRetention === true) {
    await profileStore.revokeByCreatedRef(ref);
  }
  await forgetSignInFiles(ref);
};

/** Lists all opted-in retained browser sessions on this computer (opaque metadata only; zero cookies or paths). */
const listRetainedSessions = (
  store: BrowserProfileStore = profileStore
): Promise<BrowserProfileRecord[]> => store.list();

/** Revokes one retained browser session: closes any active browser, denies new leases, and wipes the folder. */
const revokeRetainedSession = async (
  profileId: string,
  store: BrowserProfileStore = profileStore
): Promise<"pending" | "revoked"> => {
  const result = await store.revoke(profileId);
  return result.pending ? "pending" : "revoked";
};

/** Sweeps any abandoned `"pending"` or `"revoking"` retained browser profiles left by a previous gateway run. */
const sweepRetainedSessions = (
  store: BrowserProfileStore = profileStore
): Promise<number> => store.sweepPendingRevocations();

const logSignInCleanupError = (step: string, error: unknown): void => {
  log("run.error", { ...errorOf(error), step });
};

/** Closes every 1Password-started sign-in session (Disconnect or a new Connect); form sessions stay open. */
const closeOnePasswordSessions = async (): Promise<void> => {
  const entries: { ref: string; revokeNewRetention: boolean }[] = [];
  for (const [ref, held] of sessions.entries()) {
    if (held.source === "1password") {
      entries.push({ ref, revokeNewRetention: held.state === "codeNeeded" });
    }
  }
  await Promise.all(
    entries.map(({ ref, revokeNewRetention }): Promise<void> =>
      closeSignInSession(ref, { revokeNewRetention })
    )
  );
};

/** Answers card `ref` with its `signsIn` option, the site having shown him signed in, on the version his form showed. */
const answerSignedIn = async (
  ref: string,
  cardVersion: string
): Promise<void> => {
  const card = await readOpenRequestForOwner(ref);
  const signsIn = readAll()
    .get(ref)
    ?.options.find((o: { signsIn?: boolean }): boolean => o.signsIn === true);
  if (signsIn === undefined) {
    throw notDone("this card has no sign-in option.");
  }
  await answerRequestForOwner(
    card,
    { cardVersion, options: [signsIn.id] },
    "connector",
    { isSignedIn: true }
  );
};

/** Holds `session` for card `ref` as `state`, or closes it when the sign-in came to nothing. */
const keepOrClose = async (
  ref: string,
  cardVersion: string,
  result: SiteSignInResult & { session?: SiteSession },
  originMeta: {
    connectionGeneration?: number | undefined;
    createdRetention?: boolean | undefined;
    source: SignInSource;
  }
): Promise<void> => {
  const { outcome, session } = result;
  if (
    session !== undefined &&
    (outcome === "signedIn" || outcome === "codeNeeded")
  ) {
    sessions.set(ref, {
      cardVersion,
      connectionGeneration: originMeta.connectionGeneration,
      session,
      source: originMeta.source,
      state: outcome,
    });
  } else {
    await session?.close();
    if (originMeta.createdRetention === true) {
      await profileStore.revokeByCreatedRef(ref);
    }
  }
};

/** Answers card `ref` once signed in; a card he answered or that closed meanwhile closes its browser, and the refusal stands. */
const answerOrClose = async (
  ref: string,
  cardVersion: string
): Promise<void> => {
  try {
    await answerSignedIn(ref, cardVersion);
  } catch (error: unknown) {
    await closeSignInSession(ref, { revokeNewRetention: true });
    throw error;
  }
};

/**
 * Shared pre-check for every sign-in route (form, match list, and 1Password): card `ref` must be open, carry a
 * `signin` need on an https origin, and have been asked by a worker on its assignment (`SIGN_IN_IS_A_WORKERS`).
 */
const readWorkerSignInCard = async (
  ref: string
): Promise<{
  card: Awaited<ReturnType<typeof readOpenRequestForOwner>>;
  need: { account?: string | undefined; kind: "signin"; url: string };
  origin: string;
}> => {
  const card = await readOpenRequestForOwner(ref);
  const need = card.needs?.find(
    (n: { kind: string }): boolean => n.kind === "signin"
  );
  if (need?.kind !== "signin") {
    throw notDone("this card asks no sign-in.");
  }
  // Only a worker's own card wakes someone who can use the session (`SIGN_IN_IS_A_WORKERS`); a card no assignment asked
  // would sign him in for no one.
  if (readAll().get(ref)?.assignment === undefined) {
    throw notDone(
      "no worker asked this sign-in, so no one could use it: Life won't sign in for it."
    );
  }
  if (!URL.canParse(need.url) || new URL(need.url).protocol !== "https:") {
    throw notDone("a sign-in goes only to an https site.");
  }
  return { card, need, origin: new URL(need.url).origin };
};

/**
 * Runs `task` under card `ref`'s shared per-card sign-in lock after verifying the card's version matches `cardVersion`.
 * Always releases the lock on every failure path.
 */
const withCardSignInLock = async <T>(
  ref: string,
  cardVersion: string,
  task: (ctx: Awaited<ReturnType<typeof readWorkerSignInCard>>) => Promise<T>
): Promise<T> => {
  const ctx = await readWorkerSignInCard(ref);
  if (cardVersion !== ctx.card.cardVersion) {
    throw notDone("the card changed since his form showed it: open it again.");
  }
  if (running.has(ref)) {
    throw notDone("a sign-in for this card is already running.");
  }
  running.add(ref);
  try {
    return await task(ctx);
  } finally {
    running.delete(ref);
  }
};

/** Scrubs `secrets` from `error` while preserving its message shape. */
const scrubbedErrorOf = (error: unknown, secrets: readonly string[]): Error => {
  if (error instanceof Error) {
    const clean = scrubOpText(error.message, secrets);
    if (clean === error.message) {
      return error;
    }
    const copy = new Error(clean);
    copy.name = error.name;
    return copy;
  }
  return notDone("sign-in failed.");
};

const acquireOptionalRetention = async (
  staySignedIn: boolean | undefined,
  origin: string,
  account: string | undefined,
  ref: string
): Promise<{ created: boolean; lease: ProfileLease } | undefined> => {
  if (staySignedIn !== true) {
    return undefined;
  }
  if (account === undefined || account.trim() === "") {
    throw notDone(
      "an account name is needed to stay signed in on this computer."
    );
  }
  const existing = await profileStore.findActive(origin, account);
  const record =
    existing ?? (await profileStore.enroll(origin, account, ref, "pending"));
  const lease = await profileStore.acquireLease(record.id);
  return { created: existing === undefined, lease };
};

/**
 * His sign-in on card `ref` from his form: refused unless the card is open, asks a `signin`, shows the version his form
 * showed and has no sign-in running. Returns what the site showed, with no secret in it.
 */
const signInByHisWord = ({
  account,
  cardVersion,
  password,
  ref,
  staySignedIn,
}: SignInByHisWord): Promise<SiteSignInResult> =>
  withCardSignInLock(ref, cardVersion, async ({ need, origin }) => {
    await closeSignInSession(ref, { revokeNewRetention: true });
    const effectiveAccount = account ?? need.account;
    const retained = await acquireOptionalRetention(
      staySignedIn,
      origin,
      effectiveAccount,
      ref
    );
    let session: SiteSession | undefined;
    let released = false;
    const releaseLease = (): void => {
      if (!released) {
        released = true;
        if (retained !== undefined) {
          retained.lease.release().catch((error: unknown): void => {
            logSignInCleanupError("sign-in.release-lease", error);
          });
        }
      }
    };
    try {
      const result = await signInOnSite({
        account: effectiveAccount,
        keepProfile: retained !== undefined,
        onBrowserLaunched: (close): void => {
          retained?.lease.setRevoker(close);
        },
        onClosed: (): void => {
          const wasCodeNeeded = sessions.get(ref)?.state === "codeNeeded";
          if (session !== undefined && sessions.get(ref)?.session === session) {
            sessions.delete(ref);
          }
          releaseLease();
          if (wasCodeNeeded && retained?.created === true) {
            profileStore
              .revokeByCreatedRef(ref)
              .catch((error: unknown): void => {
                logSignInCleanupError("sign-in.revoke-pending", error);
              });
          }
          forgetSignInFiles(ref).catch((error: unknown): void => {
            logSignInCleanupError("sign-in.forget-files", error);
          });
        },
        password,
        profileDir: retained?.lease.dir,
        reusedProfile: retained !== undefined && !retained.created,
        shouldAbort: (): boolean => retained?.lease.isRevoked() === true,
        url: need.url,
      });
      ({ session } = result);
      if (retained?.lease.isRevoked() === true) {
        await session?.close();
        throw notDone("sign-in session was revoked.");
      }
      await keepOrClose(ref, cardVersion, result, {
        createdRetention: retained?.created,
        source: "form",
      });
      if (result.outcome === "signedIn") {
        await answerOrClose(ref, cardVersion);
        if (retained !== undefined) {
          await profileStore.activate(retained.lease.profile.id);
        }
      }
      return { outcome: result.outcome, why: result.why };
    } catch (error: unknown) {
      releaseLease();
      if (retained?.created === true) {
        await profileStore.revokeByCreatedRef(ref);
      }
      throw error;
    }
  });

/**
 * Lists saved logins matching open, worker-asked sign-in card `ref`'s exact HTTPS origin as read on the server.
 * Never takes a URL from the caller; returns `{ matches: [], error }` when 1Password is connected and fails.
 */
const listSignInMatchesByHisWord = async (
  { ref, refresh = false }: { ref: string; refresh?: boolean | undefined },
  runner: OpRunner = defaultOpRunner
): Promise<{ error?: string; matches: SignInMatch[] }> => {
  const { origin } = await readWorkerSignInCard(ref);
  return await listOnePasswordMatchesForOrigin(origin, { refresh, runner });
};

/**
 * Signs in on card `ref` using one saved 1Password login he tapped. Shares `signInByHisWord`'s card checks and
 * per-card lock; checks the 1Password connection generation before Chrome starts and again as soon as Chrome returns.
 */
const signInWithOnePasswordByHisWord = (
  {
    cardVersion,
    itemId,
    itemVersion,
    ref,
    staySignedIn,
    vaultId,
  }: OnePasswordSignInByHisWord,
  runner: OpRunner = defaultOpRunner
): Promise<SiteSignInResult> =>
  withCardSignInLock(ref, cardVersion, async ({ need, origin }) => {
    const fetched = await fetchOnePasswordLogin({
      cardAccount: need.account,
      itemId,
      itemVersion,
      origin,
      runner,
      vaultId,
    });
    let retained: { created: boolean; lease: ProfileLease } | undefined;
    let released = false;
    const releaseLease = (): void => {
      if (!released) {
        released = true;
        if (retained !== undefined) {
          retained.lease.release().catch((error: unknown): void => {
            logSignInCleanupError("sign-in.release-lease", error);
          });
        }
      }
    };
    try {
      // Checkpoint 1: before Chrome starts.
      if (onePasswordGeneration() !== fetched.generation) {
        throw notDone("1Password was disconnected during sign-in.");
      }
      await closeSignInSession(ref, { revokeNewRetention: true });
      retained = await acquireOptionalRetention(
        staySignedIn,
        origin,
        fetched.account,
        ref
      );
      let session: SiteSession | undefined;
      const result = await signInOnSite({
        account: fetched.account,
        keepProfile: retained !== undefined,
        onBrowserLaunched: (close): void => {
          retained?.lease.setRevoker(close);
        },
        onClosed: (): void => {
          const wasCodeNeeded = sessions.get(ref)?.state === "codeNeeded";
          if (session !== undefined && sessions.get(ref)?.session === session) {
            sessions.delete(ref);
          }
          releaseLease();
          if (wasCodeNeeded && retained?.created === true) {
            profileStore
              .revokeByCreatedRef(ref)
              .catch((error: unknown): void => {
                logSignInCleanupError("sign-in.revoke-pending", error);
              });
          }
          forgetSignInFiles(ref).catch((error: unknown): void => {
            logSignInCleanupError("sign-in.forget-files", error);
          });
        },
        password: fetched.password,
        profileDir: retained?.lease.dir,
        reusedProfile: retained !== undefined && !retained.created,
        shouldAbort: (): boolean => retained?.lease.isRevoked() === true,
        url: need.url,
      });
      ({ session } = result);
      if (retained?.lease.isRevoked() === true) {
        await session?.close();
        throw notDone("sign-in session was revoked.");
      }
      // Checkpoint 2: as soon as Chrome returns, before any browser is kept for a code or answered.
      if (onePasswordGeneration() !== fetched.generation) {
        await session?.close();
        if (retained?.created === true) {
          await profileStore.revokeByCreatedRef(ref);
        }
        throw notDone("1Password was disconnected during sign-in.");
      }
      await keepOrClose(ref, cardVersion, result, {
        connectionGeneration: fetched.generation,
        createdRetention: retained?.created,
        source: "1password",
      });
      if (result.outcome === "signedIn") {
        await answerOrClose(ref, cardVersion);
        if (retained !== undefined) {
          await profileStore.activate(retained.lease.profile.id);
        }
      }
      return {
        outcome: result.outcome,
        why: scrubOpText(result.why, fetched.secrets),
      };
    } catch (error: unknown) {
      releaseLease();
      if (retained?.created === true) {
        await profileStore.revokeByCreatedRef(ref);
      }
      throw scrubbedErrorOf(error, fetched.secrets);
    }
  });

/** Connects 1Password and closes any 1Password sign-ins started under an earlier connection. */
const connectOnePasswordByHisWord = (
  token: string,
  runner: OpRunner = defaultOpRunner
): Promise<OnePasswordStatus> =>
  connectOnePassword(token, {
    onConnected: closeOnePasswordSessions,
    runner,
  });

/** Disconnects 1Password and closes every 1Password-started sign-in session. */
const disconnectOnePasswordByHisWord = (
  runner: OpRunner = defaultOpRunner
): Promise<OnePasswordStatus> =>
  disconnectOnePassword({
    onDisconnected: closeOnePasswordSessions,
    runner,
  });

/** His one-use code for card `ref`'s sign-in waiting on one; the card is answered once the site shows him signed in. */
const enterCodeByHisWord = async ({
  code,
  ref,
}: CodeByHisWord): Promise<SiteSignInResult> => {
  const held = sessions.get(ref);
  if (held?.state !== "codeNeeded") {
    throw notDone("no sign-in on this card is waiting for a code.");
  }
  if (running.has(ref)) {
    throw notDone("a sign-in for this card is already running.");
  }
  running.add(ref);
  try {
    if (
      held.source === "1password" &&
      held.connectionGeneration !== onePasswordGeneration()
    ) {
      await closeSignInSession(ref, { revokeNewRetention: true });
      throw notDone("1Password was disconnected during sign-in.");
    }
    // A card he answered another way, or that closed, since the password step takes no code: its browser closes.
    const card = await readOpenRequestForOwner(ref).catch(
      async (error: unknown): Promise<never> => {
        await closeSignInSession(ref, { revokeNewRetention: true });
        throw error;
      }
    );
    // A card changed since his form showed it spends no code of his: its browser closes, he opens it again.
    if (card.cardVersion !== held.cardVersion) {
      await closeSignInSession(ref, { revokeNewRetention: true });
      throw notDone(
        "the card changed since his form showed it: open it again."
      );
    }
    const result = await held.session.enterCode(code);
    // Checkpoint 3: after a code is entered, before the card is answered or kept.
    if (
      held.source === "1password" &&
      held.connectionGeneration !== onePasswordGeneration()
    ) {
      await closeSignInSession(ref, { revokeNewRetention: true });
      throw notDone("1Password was disconnected during sign-in.");
    }
    if (result.outcome === "signedIn") {
      sessions.set(ref, { ...held, state: "signedIn" });
      await answerOrClose(ref, held.cardVersion);
      await profileStore.activateByCreatedRef(ref);
    } else if (result.outcome !== "codeNeeded") {
      await closeSignInSession(ref, { revokeNewRetention: true });
    }
    return result;
  } finally {
    running.delete(ref);
  }
};

/** A worker's use of card `ref`'s signed-in browser: read the page, open a page of its site, save one file of it, or act on an interactive card. */
interface SiteRead {
  act?: SiteAct | undefined;
  open?: string | undefined;
  ref: string;
  save?: string | undefined;
}

/** A file saved from the site, where it waits until the browser closes. */
interface SavedFile {
  path: string;
  size: number;
  type: string;
}

/** File name endings by type; anything else is `.bin`. */
const ENDINGS: Record<string, string> = {
  "application/json": "json",
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "text/csv": "csv",
  "text/html": "html",
  "text/plain": "txt",
};

/** Why card `ref` no longer lends its browser, or whether it granted interactive actions (read from the stored card alone). */
const cardCheckOf = (
  ref: string
): { error: string } | { interactive: boolean } => {
  const card = readSubmittedRequestById(ref);
  if (card === undefined || isHiddenByDeletion(deletionsNow().refs, card)) {
    return { error: "this card is gone." };
  }
  if (card.answer === undefined || !isSignedInBy(card.answer, card.options)) {
    return { error: "his answer to this card is no longer its sign-in." };
  }
  const interactive =
    card.needs?.some((n) => n.kind === "signin" && n.interactive === true) ===
    true;
  return { interactive };
};

/** Writes `bytes` as card `ref`'s next saved file, readable by his user alone. */
const keepFile = async (
  ref: string,
  { bytes, type }: { bytes: Uint8Array; type: string }
): Promise<SavedFile> => {
  const folder = join(SIGN_IN_FILES, ref);
  await mkdir(folder, { mode: 0o700, recursive: true });
  const bare = type.split(";")[0]?.trim().toLowerCase() ?? "";
  const path = join(
    folder,
    `file-${clock().getTime().toString(36)}-${randomUUID().slice(0, 8)}.${ENDINGS[bare] ?? "bin"}`
  );
  await writeFile(path, bytes, { mode: 0o600 });
  return { path, size: bytes.length, type: bare };
};

/** Runs `use` on card `ref`'s held browser; a page found off the card's site closes it. */
const onHeldPage = async <T>(
  ref: string,
  held: HeldSession,
  use: () => Promise<T>
): Promise<T> => {
  try {
    return await use();
  } catch (error: unknown) {
    if (error instanceof OffSite) {
      await closeSignInSession(ref);
      throw notDone(
        "the signed-in browser left the card's site, so Life closed it."
      );
    }
    if (held.session.page.isClosed()) {
      await closeSignInSession(ref);
      throw notDone(
        "the signed-in browser closed meanwhile (his Undo, the 30 minutes, or Chrome stopping)."
      );
    }
    throw error;
  }
};

/**
 * The asking worker's use of card `ref`'s signed-in browser, its card checked again here: still answered with its `signsIn`
 * option and not deleted (else the browser closes), one use at a time, `open` and `save` on the card's exact https origin.
 * Returns what the page shows, or the saved file; never a field's value, a cookie or the browser.
 */
const readSignedInSite = async ({
  act,
  open,
  ref,
  save,
}: SiteRead): Promise<SavedFile | ShownPage> => {
  const held = sessions.get(ref);
  if (held?.state !== "signedIn" || held.session.page.isClosed()) {
    throw notDone(
      "no signed-in browser for this card now: it closed (his Undo, the 30 minutes, or a failure)."
    );
  }
  if (using.has(ref)) {
    throw notDone("busy: the browser is still on your last call.");
  }
  using.add(ref);
  try {
    const check = cardCheckOf(ref);
    if ("error" in check) {
      await closeSignInSession(ref);
      throw notDone(check.error);
    }
    if (
      held.source === "1password" &&
      held.connectionGeneration !== onePasswordGeneration()
    ) {
      await closeSignInSession(ref);
      throw notDone("1Password was disconnected, so Life closed this browser.");
    }
    const { page } = held.session;
    if ([act, open, save].filter((v) => v !== undefined).length > 1) {
      throw notDone("at most one of open, save, or act.");
    }
    if (act !== undefined && !check.interactive) {
      throw notDone(
        "this sign-in card is read-only: it does not allow acting on the site."
      );
    }
    for (const target of [open, save]) {
      if (target !== undefined && !isOnOrigin(target, page.origin)) {
        throw notDone(`only pages of ${page.origin} itself.`);
      }
    }
    return await onHeldPage(ref, held, async () => {
      if (act !== undefined) {
        return await actOnSite(page, act);
      }
      if (save !== undefined) {
        const file = await keepFile(ref, await fetchOnSite(page, save));
        if (page.isClosed()) {
          await forgetSignInFiles(ref);
          throw notDone("the browser closed while saving.");
        }
        return file;
      }
      return open === undefined
        ? await readShown(page, check.interactive)
        : await openOnSite(page, open, check.interactive);
    });
  } finally {
    using.delete(ref);
  }
};

export type { OnePasswordSignInByHisWord, SavedFile, SignInSource, SiteRead };
export {
  closeOnePasswordSessions,
  closeSignInSession,
  connectOnePasswordByHisWord,
  disconnectOnePasswordByHisWord,
  enterCodeByHisWord,
  forgetSignInFiles,
  listRetainedSessions,
  listSignInMatchesByHisWord,
  readSignedInSite,
  revokeRetainedSession,
  signInByHisWord,
  signInWithOnePasswordByHisWord,
  sweepRetainedSessions,
};
