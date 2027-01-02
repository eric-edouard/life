import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import { readOpenAssignmentWork } from "../../agent-service-reads/assignment-power";
import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import {
  signInRefusalFor,
  signInRefusalsOf,
  signInRefusalWordsOf,
} from "../../memory/owner-requests/requests-for-owner";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { hasPairedOwnerApp } from "../connector/oauth-store";
import type {
  BrowserProfileRecord,
  ProfileLease,
} from "../platform/browser-profiles";
import {
  BrowserProfileStore,
  ProfileInUse,
} from "../platform/browser-profiles";
import type { WorkerPage } from "./file-elsewhere";
import {
  fetchElsewhere,
  forgetElsewhere,
  isLinkElsewhere,
  linkElsewhereOf,
  nameElsewhere,
} from "./file-elsewhere";
import type { FetchedFile, ShownPage } from "./shown-page";
import type { SavedFile } from "./sign-in-files";
import { forgetSignInFiles, keepFile } from "./sign-in-files";
import type { SignedInPage } from "./signed-in-page";
import { fetchOnSite, OffSite, openOnSite } from "./signed-in-page";
import type { SiteBrowserOptions } from "./site-browser";
import { launchSiteBrowser } from "./site-browser";

// The sign-ins he chose to keep on a card ("Stay signed in"): any worker at full power reads the kept site again with no
// card, one page or file a call, until he signs out in Settings or undoes that card (`SECURITY.md`, "Agents"). Every use
// is a GET of the kept origin in a browser opened for it and closed after. It asks nothing of him, so the code asks each
// time, before the browser opens and before a word is handed over: the work is open and full, he declined no sign-in to
// that site for it, an owner app is still paired to sign it out, and it was not signed out meanwhile.

/** A worker's read of a kept sign-in: one page or one file of the site, for its assignment. */
export interface KeptRead {
  account?: string | undefined;
  assignment: string;
  open?: string | undefined;
  save?: string | undefined;
}

/** What a read rests on, for tests. */
export interface KeptReadDeps {
  browser?: Pick<SiteBrowserOptions, "browserArgs" | "browserPath">;
  hasOwnerApp?: () => boolean;
  readWork?: typeof readOpenAssignmentWork;
  store?: BrowserProfileStore;
  waitMs?: number;
}

const keptProfiles = new BrowserProfileStore();
/** How long a read waits for another's browser on the same sign-in. */
const LEASE_WAIT_MS = 30 * SECOND;
const LEASE_POLL_MS = 500;
/** How long a saved file stays, as long as a card's browser would. */
const FILE_MS = 30 * MIN;

/** Lists the sign-ins kept on this computer (site, account and dates; zero cookies or paths). */
const listRetainedSessions = (
  store: BrowserProfileStore = keptProfiles
): Promise<BrowserProfileRecord[]> => store.list();

/** Signs out of one kept sign-in: closes its browser, refuses new ones, wipes its folder and the files read with it. */
const revokeRetainedSession = async (
  profileId: string,
  store: BrowserProfileStore = keptProfiles
): Promise<"pending" | "revoked"> => {
  const result = await store.revoke(profileId);
  await forgetSignInFiles(profileId);
  return result.pending ? "pending" : "revoked";
};

/** Signs out of what card `ref` kept, or was keeping. */
const signOutOfCard = async (ref: string): Promise<void> => {
  for (const id of await keptProfiles.revokeByCreatedRef(ref)) {
    await forgetSignInFiles(id);
  }
};

/** Wipes what an earlier gateway left half signed in or half signed out. */
const sweepRetainedSessions = (
  store: BrowserProfileStore = keptProfiles
): Promise<number> => store.sweepPendingRevocations();

/** Refuses when assignment `id` may not use a kept sign-in to `origin` now. */
const refuseKeptUse = async (
  id: string,
  origin: string,
  {
    hasOwnerApp = hasPairedOwnerApp,
    readWork = readOpenAssignmentWork,
  }: KeptReadDeps
): Promise<void> => {
  if (!hasOwnerApp()) {
    throw notDone(
      "no phone or Mac app is paired, so he could not sign out of a kept sign-in: Life uses none."
    );
  }
  const work = await readWork(id);
  if (work === undefined) {
    throw notDone("this assignment is closed.");
  }
  if (work.power !== "full") {
    throw notDone("this work is read-only: a stranger's words started it.");
  }
  const mergedInto = readMergedInto();
  const matterOf = (matter: string | undefined): string | undefined =>
    matter === undefined ? undefined : mergedInto(matter);
  const refusal = signInRefusalFor(
    signInRefusalsOf([...readAll().values()]).map(({ matter, ...r }) => ({
      ...r,
      ...(matter === undefined ? {} : { matter: mergedInto(matter) }),
    })),
    { assignment: id, matter: matterOf(work.matter) },
    origin
  );
  if (refusal !== undefined) {
    throw notDone(signInRefusalWordsOf(refusal));
  }
};

/** The one sign-in kept for `origin` and, when named, `account`; else a refusal scoped to this site. */
const keptProfileFor = async (
  store: BrowserProfileStore,
  origin: string,
  account: string | undefined
): Promise<BrowserProfileRecord> => {
  const kept = (await store.list()).filter((p) => p.state === "active");
  const wanted = account?.trim().toLowerCase();
  const matches = kept.filter(
    (p) =>
      p.origin === origin &&
      (wanted === undefined || p.account.toLowerCase() === wanted)
  );
  const [match, another] = matches;
  if (match !== undefined && another === undefined) {
    return match;
  }
  if (match !== undefined) {
    throw notDone(
      `several sign-ins are kept there, name one as \`account\`: ${matches.map((p) => p.account).join(", ")}.`
    );
  }
  throw notDone(
    `no sign-in is kept for ${origin}${account === undefined ? "" : ` as ${account}`}. If existing access cannot complete the task, ask him with a \`signin\` card.`
  );
};

/** Why kept sign-in `profile` can't be used any more: a newer one replaced it, or he signed out. */
const goneOf = async (
  store: BrowserProfileStore,
  { account, origin }: BrowserProfileRecord
): Promise<Error> =>
  notDone(
    (await store.list()).some(
      (p) =>
        p.state === "active" &&
        p.origin === origin &&
        p.account.toLowerCase() === account.toLowerCase()
    )
      ? "a newer sign-in took its place meanwhile: try again, no card is needed."
      : "he signed out of it meanwhile."
  );

/** Leases kept sign-in `profile`, waiting a little for another's use of it to end. */
const leaseKept = async (
  store: BrowserProfileStore,
  profile: BrowserProfileRecord,
  waitMs: number
): Promise<ProfileLease> => {
  const until = clock().getTime() + waitMs;
  for (;;) {
    try {
      return await store.acquireLease(profile.id);
    } catch (error: unknown) {
      if (!(error instanceof ProfileInUse)) {
        const isKept = (await store.list()).some(
          (p) => p.id === profile.id && p.state === "active"
        );
        throw isKept ? error : await goneOf(store, profile);
      }
      if (clock().getTime() >= until) {
        throw notDone(
          "other work has this sign-in open now, for 30 minutes at most: try again later, no card is needed."
        );
      }
      await delay(LEASE_POLL_MS);
    }
  }
};

/** Opens Life's browser on the leased profile, reads one page or file of `origin`, and closes it. */
const readInBrowser = async (
  lease: ProfileLease,
  origin: string,
  { open, save }: Pick<KeptRead, "open" | "save">,
  browser: KeptReadDeps["browser"]
): Promise<{ file: FetchedFile } | { page: ShownPage }> => {
  const b = await launchSiteBrowser(origin, {
    ...browser,
    profileDir: lease.dir,
    shouldAbort: lease.isRevoked,
  });
  lease.setRevoker(b.close);
  const page: SignedInPage = {
    isClosed: b.isClosed,
    origin,
    send: b.send,
    session: b.session,
    watchRedirect: b.watchRedirect,
  };
  try {
    if (save === undefined) {
      return { page: await openOnSite(page, open ?? origin) };
    }
    // The file is fetched by a page of its own site: Life's blank one, since any of the site's may refuse or redirect.
    await b.answerNextPageBlank();
    await openOnSite(page, `${origin}/`);
    return { file: await fetchOnSite(page, save) };
  } finally {
    await b.close();
  }
};

/** Reads one page or file with kept sign-in `profile`, for the assignment, checked before and after. */
const readWithKept = async (
  profile: BrowserProfileRecord,
  { assignment, open, save }: Omit<KeptRead, "account">,
  deps: KeptReadDeps = {}
): Promise<SavedFile | WorkerPage> => {
  const { browser, store = keptProfiles, waitMs = LEASE_WAIT_MS } = deps;
  const { account, id, origin } = profile;
  const lease = await leaseKept(store, profile, waitMs);
  // Held until the answer is ready, so that a sign-out at any moment is seen.
  try {
    await refuseKeptUse(assignment, origin, deps);
    if (save === undefined) {
      forgetElsewhere(assignment);
    }
    const read =
      save !== undefined && isLinkElsewhere(save)
        ? { file: await fetchElsewhere(linkElsewhereOf(assignment, save).href) }
        : await readInBrowser(lease, origin, { open, save }, browser);
    await refuseKeptUse(assignment, origin, deps);
    const answer =
      "page" in read
        ? nameElsewhere(assignment, { account, origin }, read.page)
        : await keepFile(id, read.file);
    if (lease.isRevoked()) {
      await forgetSignInFiles(id);
      throw await goneOf(store, profile);
    }
    if ("path" in answer) {
      setTimeout((): void => {
        rm(answer.path, { force: true }).catch((error: unknown): void => {
          log("run.error", { ...errorOf(error), step: "kept-sign-ins.files" });
        });
      }, FILE_MS).unref();
    }
    return answer;
  } catch (error: unknown) {
    if (lease.isRevoked()) {
      throw await goneOf(store, profile);
    }
    if (error instanceof OffSite) {
      throw notDone("the site sent the browser elsewhere, so Life closed it.");
    }
    throw error;
  } finally {
    await lease.release();
  }
};

/** Availability only. No account labels, browser lease, request to the site or claim that cookies still work. */
export async function checkKeptSite(
  { assignment, checkKept }: { assignment: string; checkKept: string },
  deps: KeptReadDeps = {}
) {
  const url = new URL(checkKept);
  if (url.protocol !== "https:" || url.username || url.password)
    throw notDone("Give an HTTPS address without credentials.");
  await refuseKeptUse(assignment, url.origin, deps);
  const profiles = await (deps.store ?? keptProfiles).list();
  await refuseKeptUse(assignment, url.origin, deps);
  return {
    kept: profiles.some((p) => p.state === "active" && p.origin === url.origin),
  };
}

/** A worker's read of a site he is kept signed in to, with no card: one page (`open`) or one file (`save`) of it. */
const readKeptSite = async (
  read: KeptRead,
  deps: KeptReadDeps = {}
): Promise<SavedFile | WorkerPage> => {
  const target = read.open ?? read.save;
  if (
    target === undefined ||
    (read.open !== undefined) === (read.save !== undefined)
  ) {
    throw notDone("give `open` or `save`, one of them.");
  }
  const link =
    read.save !== undefined && isLinkElsewhere(read.save)
      ? linkElsewhereOf(read.assignment, read.save)
      : undefined;
  const { origin, protocol } = new URL(link?.origin ?? target);
  if (protocol !== "https:") {
    throw notDone("a kept sign-in is read over https only.");
  }
  await refuseKeptUse(read.assignment, origin, deps);
  return await readWithKept(
    await keptProfileFor(
      deps.store ?? keptProfiles,
      origin,
      read.account ?? link?.account
    ),
    read,
    deps
  );
};

export {
  keptProfiles,
  listRetainedSessions,
  readKeptSite,
  readWithKept,
  revokeRetainedSession,
  signOutOfCard,
  sweepRetainedSessions,
};
