import { SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { deletionsNow } from "../../memory/corrections/corrections";
import {
  answerRequestForOwner,
  NO_LONGER_OPEN,
} from "../../memory/needs-owner/answer-owner-request";
import { isSignedInBy } from "../../memory/owner-requests/requests-for-owner";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import type { ProfileLease } from "../platform/browser-profiles";
import type { CaptchaPicture } from "../platform/captcha";
import type { WorkerPage } from "./file-elsewhere";
import {
  fetchElsewhere,
  forgetElsewhere,
  isLinkElsewhere,
  linkElsewhereOf,
  nameElsewhere,
} from "./file-elsewhere";
import {
  keptProfiles,
  readKeptSite,
  readWithKept,
  signOutOfCard,
} from "./kept-sign-ins";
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
import type { ShownPage } from "./shown-page";
import type { SavedFile } from "./sign-in-files";
import { forgetSignInFiles, keepFile } from "./sign-in-files";
import type { SiteAct } from "./signed-in-page";
import {
  actOnSite,
  fetchOnSite,
  isOnOrigin,
  OffSite,
  openOnSite,
  readShown,
} from "./signed-in-page";
import type {
  CaptchaPress,
  SiteSession,
  SiteSignInResult,
} from "./site-sign-in";
import { signInOnSite } from "./site-sign-in";

// His sign-in from his card's own form (his ruling D1 of 17 Dec 2026): his password comes over the Mac link to
// `POST /sign-in` and goes only to Life's sign-in browser for the card's exact site (`signInOnSite`), never a record, a
// log or a model. One sign-in per card at a time. His card is answered with its `signsIn` option only once the site
// showed him signed in, on the version his form showed; a refused password, an unknown page, a code or a CAPTCHA
// leaves the card open for his next try. The signed-in browser stays in this process for the card's task until its deadline, and is
// forgotten the moment it closes; his Undo, or a card no longer open, closes it. With "Stay signed in" the sign-in is
// kept instead (`kept-sign-ins.ts`): a read-only card's browser closes at once and each read opens it again, so one card
// never holds it from other work. The asking worker's reads of that site (`readSignedInSite`, by the agent tool server
// over the local route `POST /sign-in/use`) check the card again here.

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

/** His look at the CAPTCHA a sign-in waits on, and his press on its picture. */
interface CaptchaByHisWord {
  cardVersion: string;
  press?: CaptchaPress | undefined;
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

/** Cards whose sign-in is running now: a second submit waits for the first's outcome. */
const running = new Set<string>();

/** What a held sign-in waits on him for, before the site shows him signed in. */
type Waiting = "captchaNeeded" | "codeNeeded";
const isWaitingOutcome = (
  outcome: SiteSignInResult["outcome"]
): outcome is Waiting =>
  outcome === "captchaNeeded" || outcome === "codeNeeded";
/** How often a sign-in waiting on him looks whether its card is still open. */
const CARD_CHECK_MS = 5 * SECOND;

/** A signed-in browser, or one waiting on him, with the card's version. */
interface HeldSession {
  cardVersion: string;
  /** The 1Password connection it began under; none from his form. */
  connectionGeneration: number | undefined;
  /** The card lets its worker act on the site, not only read it. */
  isInteractive: boolean;
  /** The profile he keeps it in, when he chose to stay signed in. */
  keptIn: string | undefined;
  session: SiteSession;
  state: Waiting | "signedIn";
}
/** Signed-in browsers, and those waiting on him, by card; one leaves the moment its browser closes. */
const sessions = new Map<string, HeldSession>();

/** Cards whose browser a worker is using now: one use at a time. */
const using = new Set<string>();

/** Where each kept card's sign-in landed: its first read when it names no page. */
const landedAt = new Map<string, string>();

/** Closes and forgets card `ref`'s browser, if any; `signOut` also wipes what it kept: his Undo of a sign-in, or one that came to nothing. */
const closeSignInSession = async (
  ref: string,
  options: { signOut?: boolean } = {}
): Promise<void> => {
  const held = sessions.get(ref);
  sessions.delete(ref);
  forgetElsewhere(ref);
  await held?.session.close();
  if (options.signOut === true) {
    landedAt.delete(ref);
    await signOutOfCard(ref);
  }
  await forgetSignInFiles(ref);
};

/** Closes every open browser 1Password signed in (Disconnect or a new Connect); his form's stay open, and so does a finished sign-in he chose to keep, until he signs out of it. */
const closeOnePasswordSessions = async (): Promise<void> => {
  await Promise.all(
    [...sessions]
      .filter(([, held]) => held.connectionGeneration !== undefined)
      .map(([ref, held]) =>
        closeSignInSession(ref, { signOut: held.state !== "signedIn" })
      )
  );
};

/** Whether 1Password was disconnected or connected anew since a sign-in under `generation` began; never for his form's. */
const isDisconnectedSince = (generation: number | undefined): boolean =>
  generation !== undefined && generation !== onePasswordGeneration();
const DISCONNECTED = "1Password was disconnected during sign-in.";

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

/**
 * Answers card `ref` once signed in as `held`, and keeps the sign-in he chose to; a card he answered or that closed
 * meanwhile closes its browser, and the refusal stands.
 */
const finishSignIn = async (ref: string, held: HeldSession): Promise<void> => {
  const { cardVersion, isInteractive, keptIn, session } = held;
  try {
    if (keptIn !== undefined && !isInteractive) {
      // Its site's first page serves when this one can't be read.
      try {
        landedAt.set(ref, (await readShown(session.page)).url);
      } catch (error: unknown) {
        log("run.error", { ...errorOf(error), step: "sign-in.landed" });
      }
      sessions.delete(ref);
      await session.close();
    }
    await answerSignedIn(ref, cardVersion);
    if (keptIn !== undefined) {
      await keptProfiles.activate(keptIn);
    }
  } catch (error: unknown) {
    await closeSignInSession(ref, { signOut: true });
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
  need: {
    account?: string | undefined;
    interactive?: boolean | undefined;
    kind: "signin";
    url: string;
  };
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

/** A login for card `ref`, from his form or 1Password (`generation`, the connection it came from). */
interface CardLogin {
  account: string | undefined;
  generation?: number;
  password: string;
  staySignedIn: boolean | undefined;
}

/** A new profile to keep card `ref`'s sign-in in. */
const leaseNewProfile = async (
  origin: string,
  account: string | undefined,
  ref: string
): Promise<ProfileLease> => {
  if (account === undefined || account.trim() === "") {
    throw notDone(
      "an account name is needed to stay signed in on this computer."
    );
  }
  const { id } = await keptProfiles.enroll(origin, account, ref);
  return await keptProfiles.acquireLease(id);
};

/** Whether card `ref` still asks for the sign-in `held` waits on: open, at the version his form showed. */
const isStillAsked = async (
  ref: string,
  { cardVersion }: HeldSession
): Promise<boolean> => {
  try {
    return (await readOpenRequestForOwner(ref)).cardVersion === cardVersion;
  } catch (error: unknown) {
    if (error instanceof Error && error.message === NO_LONGER_OPEN) {
      return false;
    }
    throw error;
  }
};

/** Closes `session` once card `ref` no longer asks for it (answered another way, withdrawn, changed), while it waits on him: his phone may never call again. */
const watchCard = (ref: string, session: SiteSession): void => {
  const look = async (): Promise<void> => {
    const held = sessions.get(ref);
    if (held?.session !== session || held.state === "signedIn") {
      clearInterval(timer);
      return;
    }
    // A step of his running now checks the card itself.
    if (!running.has(ref) && !(await isStillAsked(ref, held))) {
      clearInterval(timer);
      await closeSignInSession(ref, { signOut: true });
    }
  };
  const timer = setInterval((): void => {
    look().catch((error: unknown): void => {
      log("run.error", { ...errorOf(error), step: "sign-in.card" });
    });
  }, CARD_CHECK_MS);
  timer.unref();
};

/** Signs in on card `ref` with `login`, holds its browser for a code or the task, and answers the card once signed in. */
const signInOnCard = async (
  ref: string,
  { card, need, origin }: Awaited<ReturnType<typeof readWorkerSignInCard>>,
  { account, generation, password, staySignedIn }: CardLogin
): Promise<SiteSignInResult> => {
  // Checked before the browser starts and again as soon as it returns, before it is kept for a code or answers the card.
  if (isDisconnectedSince(generation)) {
    throw notDone(DISCONNECTED);
  }
  await closeSignInSession(ref, { signOut: true });
  let lease: ProfileLease | undefined;
  let session: SiteSession | undefined;
  const release = async (): Promise<void> => {
    await lease?.release();
  };
  const onClosed = async (): Promise<void> => {
    const held = sessions.get(ref);
    if (session !== undefined && held?.session === session) {
      sessions.delete(ref);
    }
    await release();
    await (held !== undefined &&
    held.session === session &&
    held.state !== "signedIn"
      ? closeSignInSession(ref, { signOut: true })
      : forgetSignInFiles(ref));
  };
  try {
    if (staySignedIn === true) {
      lease = await leaseNewProfile(origin, account, ref);
    }
    const { session: opened, ...result } = await signInOnSite({
      account,
      onBrowserLaunched: (close): void => {
        lease?.setRevoker(close);
      },
      onClosed: (): void => {
        onClosed().catch((error: unknown): void => {
          log("run.error", { ...errorOf(error), step: "sign-in.closed" });
        });
      },
      password,
      profileDir: lease?.dir,
      shouldAbort: (): boolean => lease?.isRevoked() === true,
      url: need.url,
    });
    session = opened;
    if (lease?.isRevoked() === true) {
      throw notDone("sign-in session was revoked.");
    }
    if (isDisconnectedSince(generation)) {
      throw notDone(DISCONNECTED);
    }
    if (
      session === undefined ||
      (result.outcome !== "signedIn" && !isWaitingOutcome(result.outcome))
    ) {
      await session?.close();
      await signOutOfCard(ref);
      return result;
    }
    const held: HeldSession = {
      cardVersion: card.cardVersion,
      connectionGeneration: generation,
      isInteractive: need.interactive === true,
      keptIn: lease?.profile.id,
      session,
      state: result.outcome,
    };
    sessions.set(ref, held);
    if (held.state === "signedIn") {
      await finishSignIn(ref, held);
    } else {
      watchCard(ref, session);
    }
    return result;
  } catch (error: unknown) {
    await session?.close();
    await release();
    await signOutOfCard(ref);
    throw error;
  }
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
  withCardSignInLock(ref, cardVersion, (ctx) =>
    signInOnCard(ref, ctx, {
      account: account ?? ctx.need.account,
      password,
      staySignedIn,
    })
  );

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
  withCardSignInLock(ref, cardVersion, async (ctx) => {
    const fetched = await fetchOnePasswordLogin({
      cardAccount: ctx.need.account,
      itemId,
      itemVersion,
      origin: ctx.origin,
      runner,
      vaultId,
    });
    try {
      const { outcome, why } = await signInOnCard(ref, ctx, {
        account: fetched.account,
        generation: fetched.generation,
        password: fetched.password,
        staySignedIn,
      });
      return { outcome, why: scrubOpText(why, fetched.secrets) };
    } catch (error: unknown) {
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

/**
 * Goes on with card `ref`'s sign-in, which waits on him for `state`: `step` runs under the card's lock, on a card still open
 * at the version his form showed, and what it comes to is held, answers the card or closes the browser. Else `refusal`.
 */
const goOnWith = async <T extends SiteSignInResult>(
  ref: string,
  { refusal, state }: { refusal: string; state: Waiting },
  step: (held: HeldSession) => Promise<T>
): Promise<T> => {
  const held = sessions.get(ref);
  if (held?.state !== state) {
    throw notDone(refusal);
  }
  if (running.has(ref)) {
    throw notDone("a sign-in for this card is already running.");
  }
  running.add(ref);
  try {
    if (isDisconnectedSince(held.connectionGeneration)) {
      await closeSignInSession(ref, { signOut: true });
      throw notDone(DISCONNECTED);
    }
    // A card he answered another way, or that closed, since the password step goes no further: its browser closes.
    const card = await readOpenRequestForOwner(ref).catch(
      async (error: unknown): Promise<never> => {
        await closeSignInSession(ref, { signOut: true });
        throw error;
      }
    );
    // A card changed since his form showed it spends nothing of his: its browser closes, he opens it again.
    if (card.cardVersion !== held.cardVersion) {
      await closeSignInSession(ref, { signOut: true });
      throw notDone(
        "the card changed since his form showed it: open it again."
      );
    }
    const result = await step(held);
    // Checked again after the step, before the card is answered or kept.
    if (isDisconnectedSince(held.connectionGeneration)) {
      await closeSignInSession(ref, { signOut: true });
      throw notDone(DISCONNECTED);
    }
    if (result.outcome === "signedIn") {
      const signedIn: HeldSession = { ...held, state: "signedIn" };
      sessions.set(ref, signedIn);
      await finishSignIn(ref, signedIn);
    } else if (isWaitingOutcome(result.outcome)) {
      if (sessions.get(ref) === held) {
        sessions.set(ref, { ...held, state: result.outcome });
      }
    } else {
      await closeSignInSession(ref, { signOut: true });
    }
    return result;
  } finally {
    running.delete(ref);
  }
};

/** His one-use code for card `ref`'s sign-in waiting on one; the card is answered once the site shows him signed in. */
const enterCodeByHisWord = ({
  code,
  ref,
}: CodeByHisWord): Promise<SiteSignInResult> =>
  goOnWith(
    ref,
    {
      refusal: "no sign-in on this card is waiting for a code.",
      state: "codeNeeded",
    },
    (held) => held.session.enterCode(code)
  );

/**
 * The CAPTCHA card `ref`'s sign-in waits on: its picture, after his press on the last one if he made one. Solved, the
 * sign-in goes on by itself and this says what it came to; again to a call after a
 * dropped connection, whose press then does nothing.
 */
const solveCaptchaByHisWord = ({
  cardVersion,
  press,
  ref,
}: CaptchaByHisWord): Promise<
  SiteSignInResult & { captcha?: CaptchaPicture }
> => {
  const now = sessions.get(ref);
  if (now?.cardVersion === cardVersion) {
    const outcome = running.has(ref) ? "captchaNeeded" : now.state;
    if (running.has(ref) || outcome !== "captchaNeeded") {
      return Promise.resolve({ outcome, why: "" });
    }
  }
  return goOnWith(
    ref,
    {
      refusal: "this CAPTCHA is closed: start the sign-in again.",
      state: "captchaNeeded",
    },
    (held) => {
      if (held.cardVersion !== cardVersion) {
        throw notDone(
          "the card changed since his form showed it: open it again."
        );
      }
      return held.session.solveCaptcha(press);
    }
  );
};

/** A worker's use of card `ref`'s signed-in browser: read the page, open a page of its site, save one file of it, or act on an interactive card. */
interface SiteRead {
  act?: SiteAct | undefined;
  open?: string | undefined;
  ref: string;
  save?: string | undefined;
}

/** Why card `ref` no longer lends its browser, or whether it granted interactive actions (read from the stored card alone). */
const cardCheckOf = (
  ref: string
): { error: string } | { assignment?: string; interactive: boolean } => {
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
  return {
    ...(card.assignment === undefined ? {} : { assignment: card.assignment }),
    interactive,
  };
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
}: SiteRead): Promise<SavedFile | WorkerPage> => {
  if ([act, open, save].filter((v) => v !== undefined).length > 1) {
    throw notDone("at most one of open, save, or act.");
  }
  const held = sessions.get(ref);
  if (held?.state !== "signedIn" || held.session.page.isClosed()) {
    const kept = await keptProfiles.readByCreatedRef(ref);
    const check = cardCheckOf(ref);
    if (
      kept !== undefined &&
      act === undefined &&
      "assignment" in check &&
      check.assignment !== undefined
    ) {
      if (save !== undefined && isLinkElsewhere(save)) {
        return await readKeptSite({ assignment: check.assignment, save });
      }
      const target = open ?? save ?? landedAt.get(ref) ?? kept.origin;
      if (!isOnOrigin(target, kept.origin)) {
        throw notDone(`only pages of ${kept.origin} itself.`);
      }
      return await readWithKept(kept, {
        assignment: check.assignment,
        ...(save === undefined ? { open: target } : { save }),
      });
    }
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
    if (isDisconnectedSince(held.connectionGeneration)) {
      await closeSignInSession(ref);
      throw notDone("1Password was disconnected, so Life closed this browser.");
    }
    const { page } = held.session;
    if (act !== undefined && !check.interactive) {
      throw notDone(
        "this sign-in card is read-only: it does not allow acting on the site."
      );
    }
    const link =
      save !== undefined && isLinkElsewhere(save)
        ? linkElsewhereOf(ref, save).href
        : undefined;
    for (const target of [open, link === undefined ? save : undefined]) {
      if (target !== undefined && !isOnOrigin(target, page.origin)) {
        throw notDone(`only pages of ${page.origin} itself.`);
      }
    }
    return await onHeldPage(ref, held, async () => {
      const shown = (now: ShownPage): WorkerPage =>
        nameElsewhere(ref, { origin: page.origin }, now);
      if (save === undefined) {
        forgetElsewhere(ref);
      }
      if (act !== undefined) {
        return shown(await actOnSite(page, act));
      }
      if (save !== undefined) {
        const file = await keepFile(
          ref,
          link === undefined
            ? await fetchOnSite(page, save)
            : await fetchElsewhere(link)
        );
        if (page.isClosed()) {
          await forgetSignInFiles(ref);
          throw notDone("the browser closed while saving.");
        }
        return file;
      }
      return shown(
        open === undefined
          ? await readShown(page, check.interactive)
          : await openOnSite(page, open, check.interactive)
      );
    });
  } finally {
    using.delete(ref);
  }
};

export type { OnePasswordSignInByHisWord, SiteRead };
export {
  closeOnePasswordSessions,
  closeSignInSession,
  connectOnePasswordByHisWord,
  disconnectOnePasswordByHisWord,
  enterCodeByHisWord,
  listSignInMatchesByHisWord,
  readSignedInSite,
  signInByHisWord,
  signInWithOnePasswordByHisWord,
  solveCaptchaByHisWord,
};
