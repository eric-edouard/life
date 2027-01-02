import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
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
import type { ProfileLease } from "../platform/browser-profiles";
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
  fetchOnePasswordOtp,
  listOnePasswordMatchesForOrigin,
  onePasswordGeneration,
} from "./one-password-vault";
import type { BrowserTurnResult } from "./owner-browser-turns";
import {
  registerBrowserTurn,
  unregisterBrowserTurn,
  watchCardWhile,
  withCardTurnLock,
} from "./owner-browser-turns";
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
  SiteSession,
  SiteSignInApproval,
  SiteSignInOtp,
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

/** His explicit confirmation to read one bound 1Password OTP for an active code challenge. */
interface OnePasswordCodeByHisWord {
  cardVersion: string;
  challengeOrigin: string;
  itemId: string;
  itemVersion: string;
  ref: string;
  vaultId: string;
}

/** His explicit one-attempt approval for a post-submit redirect or uncertain account handoff. */
interface ApproveSignInByHisWord {
  approvalKind: SiteSignInApproval["kind"];
  cardVersion: string;
  ref: string;
  targetOrigin: string;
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

/** What a held sign-in waits on him for, before the site shows him signed in. */
type Waiting = "approvalNeeded" | "captchaNeeded" | "codeNeeded";
const isWaitingOutcome = (
  outcome: SiteSignInResult["outcome"]
): outcome is Waiting =>
  outcome === "approvalNeeded" ||
  outcome === "captchaNeeded" ||
  outcome === "codeNeeded";

/** A signed-in browser, or one waiting on him, with the card's version. */
interface HeldSession {
  /** One-attempt pending approval bound to this held session; cleared the moment it is acted on. */
  approval?: SiteSignInApproval | undefined;
  cardVersion: string;
  /** The 1Password connection it began under; none from his form. */
  connectionGeneration: number | undefined;
  /** The card lets its worker act on the site, not only read it. */
  isInteractive: boolean;
  /** The profile he keeps it in, when he chose to stay signed in. */
  keptIn: string | undefined;
  /** Non-secret 1Password binding for an owner-confirmed OTP on the active challenge only. */
  onePasswordBinding?: SiteSignInOtp | undefined;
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
  unregisterBrowserTurn(ref);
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
const opening = new Set<() => Promise<void>>();
const closeOnePasswordSessions = async (): Promise<void> => {
  await Promise.all([
    ...[...opening].map((close) => close()),
    ...[...sessions]
      .filter(([, held]) => held.connectionGeneration !== undefined)
      .map(([ref, held]) =>
        closeSignInSession(ref, { signOut: held.state !== "signedIn" })
      ),
  ]);
};

/** Whether 1Password was disconnected or connected anew since a sign-in under `generation` began; never for his form's. */
const isDisconnectedSince = (generation: number | undefined): boolean =>
  generation !== undefined && generation !== onePasswordGeneration();

const requireCurrentSession = (ref: string, held: HeldSession): void => {
  if (sessions.get(ref) !== held) {
    throw notDone(
      isDisconnectedSince(held.connectionGeneration)
        ? DISCONNECTED
        : "This sign-in has closed. Start again."
    );
  }
};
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
 * Runs `task` under card `ref`'s shared per-card lock after verifying the card's version matches `cardVersion`.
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
  return await withCardTurnLock(
    ref,
    "a sign-in for this card is already running.",
    () => task(ctx)
  );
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
  onePassword?: {
    hasOtp: boolean;
    itemId: string;
    itemVersion: string;
    vaultId: string;
  };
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

/** Watches card `ref` while waiting on a code or approval step, or registers its CAPTCHA in the shared browser-turn registry. */
const trackWaitingSignIn = (ref: string, held: HeldSession): void => {
  if (held.state === "codeNeeded" || held.state === "approvalNeeded") {
    const waitingState = held.state;
    unregisterBrowserTurn(ref);
    watchCardWhile(
      ref,
      held.cardVersion,
      () => {
        const now = sessions.get(ref);
        return now?.session === held.session && now.state === waitingState;
      },
      async () => {
        await closeSignInSession(ref, { signOut: true });
      },
      "sign-in.card"
    );
    return;
  }
  if (held.state !== "captchaNeeded") {
    return;
  }
  registerBrowserTurn(ref, {
    cardVersion: held.cardVersion,
    checkReady: () =>
      isDisconnectedSince(held.connectionGeneration) ? DISCONNECTED : undefined,
    onCardClosed: async () => {
      if (sessions.get(ref)?.session === held.session) {
        await closeSignInSession(ref, { signOut: true });
      }
    },
    run: async (action): Promise<BrowserTurnResult> => {
      const current = sessions.get(ref);
      if (
        current?.session !== held.session ||
        current.state !== "captchaNeeded"
      ) {
        throw notDone("this CAPTCHA is closed: start the sign-in again.");
      }
      const { applied, approval, outcome, view, why } =
        await held.session.handleCaptcha(action);
      requireCurrentSession(ref, current);
      if (isDisconnectedSince(held.connectionGeneration)) {
        await closeSignInSession(ref, { signOut: true });
        throw notDone(DISCONNECTED);
      }
      if (outcome === "captchaNeeded") {
        return {
          ...(applied === undefined ? {} : { applied }),
          outcome: "waiting",
          ...(view ? { view } : {}),
          why,
        };
      }
      if (outcome === "signedIn") {
        const signedIn: HeldSession = { ...current, state: "signedIn" };
        sessions.set(ref, signedIn);
        await finishSignIn(ref, signedIn);
        return {
          ...(applied === undefined ? {} : { applied }),
          outcome: "signedIn",
          why,
        };
      }
      if (outcome === "codeNeeded" || outcome === "approvalNeeded") {
        const otpBinding =
          outcome === "codeNeeded" ? current.onePasswordBinding : undefined;
        const next: HeldSession = {
          ...current,
          approval: outcome === "approvalNeeded" ? approval : undefined,
          onePasswordBinding: otpBinding,
          state: outcome,
        };
        if (sessions.get(ref) === current) {
          sessions.set(ref, next);
          trackWaitingSignIn(ref, next);
        }
        return {
          ...(applied === undefined ? {} : { applied }),
          outcome,
          why,
          ...(approval ? { approval } : {}),
          ...(otpBinding ? { onePasswordOtp: otpBinding } : {}),
        };
      }
      await closeSignInSession(ref, { signOut: true });
      return { outcome, why };
    },
  });
};

/** Signs in on card `ref` with `login`, holds its browser for a code or the task, and answers the card once signed in. */
const signInOnCard = async (
  ref: string,
  { card, need, origin }: Awaited<ReturnType<typeof readWorkerSignInCard>>,
  { account, generation, onePassword, password, staySignedIn }: CardLogin
): Promise<SiteSignInResult> => {
  // Checked before the browser starts and again as soon as it returns, before it is kept for a code or answers the card.
  if (isDisconnectedSince(generation)) {
    throw notDone(DISCONNECTED);
  }
  await closeSignInSession(ref, { signOut: true });
  let lease: ProfileLease | undefined;
  let closeOpening: (() => Promise<void>) | undefined;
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
        if (generation !== undefined) {
          closeOpening = close;
          opening.add(close);
        }
      },
      onClosed: (): void => {
        onClosed().catch((error: unknown): void => {
          log("run.error", { ...errorOf(error), step: "sign-in.closed" });
        });
      },
      password,
      profileDir: lease?.dir,
      shouldAbort: (): boolean =>
        lease?.isRevoked() === true || isDisconnectedSince(generation),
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
    const onePasswordBinding: SiteSignInOtp | undefined =
      generation !== undefined && onePassword?.hasOtp === true
        ? {
            challengeOrigin: origin,
            itemId: onePassword.itemId,
            itemVersion: onePassword.itemVersion,
            vaultId: onePassword.vaultId,
          }
        : undefined;
    const held: HeldSession = {
      approval:
        result.outcome === "approvalNeeded" ? result.approval : undefined,
      cardVersion: card.cardVersion,
      connectionGeneration: generation,
      isInteractive: need.interactive === true,
      keptIn: lease?.profile.id,
      onePasswordBinding,
      session,
      state: result.outcome,
    };
    sessions.set(ref, held);
    if (closeOpening) opening.delete(closeOpening);
    if (held.state === "signedIn") {
      await finishSignIn(ref, held);
    } else {
      trackWaitingSignIn(ref, held);
    }
    return result.outcome === "codeNeeded" && onePasswordBinding !== undefined
      ? { ...result, onePasswordOtp: onePasswordBinding }
      : result;
  } catch (error: unknown) {
    await session?.close();
    await release();
    await signOutOfCard(ref);
    throw error;
  } finally {
    if (closeOpening) opening.delete(closeOpening);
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
      const result = await signInOnCard(ref, ctx, {
        account: fetched.account,
        generation: fetched.generation,
        onePassword: {
          hasOtp: fetched.hasOtp,
          itemId,
          itemVersion,
          vaultId,
        },
        password: fetched.password,
        staySignedIn,
      });
      return {
        ...result,
        why: scrubOpText(result.why, fetched.secrets),
      };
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
 * Goes on with card `ref`'s sign-in waiting on a code step: runs under the shared per-card lock on a card still open
 * at the version his form showed, then holds (watching code or registering a CAPTCHA turn), answers the card, or closes.
 */
const enterCodeByHisWord = ({
  code,
  ref,
}: CodeByHisWord): Promise<SiteSignInResult> => {
  const held = sessions.get(ref);
  if (held?.state !== "codeNeeded") {
    throw notDone("no sign-in on this card is waiting for a code.");
  }
  return withCardTurnLock(
    ref,
    "a sign-in for this card is already running.",
    async () => {
      const current = sessions.get(ref);
      if (current !== held || current.state !== "codeNeeded") {
        throw notDone("no sign-in on this card is waiting for a code.");
      }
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
      requireCurrentSession(ref, held);
      const result = await held.session.enterCode(code);
      requireCurrentSession(ref, held);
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
          const next: HeldSession = {
            ...held,
            approval:
              result.outcome === "approvalNeeded" ? result.approval : undefined,
            onePasswordBinding:
              result.outcome === "codeNeeded"
                ? held.onePasswordBinding
                : undefined,
            state: result.outcome,
          };
          sessions.set(ref, next);
          trackWaitingSignIn(ref, next);
        }
      } else {
        await closeSignInSession(ref, { signOut: true });
      }
      return result.outcome === "codeNeeded" &&
        held.onePasswordBinding !== undefined
        ? { ...result, onePasswordOtp: held.onePasswordBinding }
        : result;
    }
  );
};

/**
 * Owner-confirmed 1Password OTP on the active bound code challenge only.
 * Verifies ref, cardVersion, vaultId, itemId, itemVersion, connectionGeneration, and live challenge origin
 * before and after running `op`. Never returns the OTP code; missing/ambiguous/stale refuses for manual entry.
 */
const enterOnePasswordCodeByHisWord = (
  input: OnePasswordCodeByHisWord,
  runner: OpRunner = defaultOpRunner
): Promise<SiteSignInResult> => {
  const held = sessions.get(input.ref);
  if (held?.state !== "codeNeeded") {
    throw notDone("no sign-in on this card is waiting for a code.");
  }
  return withCardTurnLock(
    input.ref,
    "a sign-in for this card is already running.",
    async () => {
      const current = sessions.get(input.ref);
      if (current !== held || current.state !== "codeNeeded") {
        throw notDone("no sign-in on this card is waiting for a code.");
      }
      if (isDisconnectedSince(held.connectionGeneration)) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(DISCONNECTED);
      }
      const card = await readOpenRequestForOwner(input.ref).catch(
        async (error: unknown): Promise<never> => {
          await closeSignInSession(input.ref, { signOut: true });
          throw error;
        }
      );
      if (
        card.cardVersion !== held.cardVersion ||
        input.cardVersion !== held.cardVersion
      ) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(
          "the card changed since his form showed it: open it again."
        );
      }
      const binding = held.onePasswordBinding;
      if (binding === undefined) {
        throw notDone(
          "this sign-in has no bound 1Password one-time code: enter it manually."
        );
      }
      if (
        binding.vaultId !== input.vaultId ||
        binding.itemId !== input.itemId ||
        binding.itemVersion !== input.itemVersion ||
        binding.challengeOrigin !== input.challengeOrigin ||
        held.session.origin !== input.challengeOrigin
      ) {
        throw notDone(
          "that 1Password code does not match the active sign-in challenge: enter it manually."
        );
      }
      const liveOrigin = await held.session.currentOrigin().catch((): never => {
        throw notDone("Could not verify the sign-in page. Start again.");
      });
      if (liveOrigin !== binding.challengeOrigin) {
        throw notDone(
          "the sign-in page left the card's site: enter the code manually or start over."
        );
      }
      const otp = await fetchOnePasswordOtp({
        itemId: binding.itemId,
        itemVersion: binding.itemVersion,
        origin: binding.challengeOrigin,
        runner,
        vaultId: binding.vaultId,
      });
      if (
        isDisconnectedSince(held.connectionGeneration) ||
        otp.generation !== held.connectionGeneration
      ) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(DISCONNECTED);
      }
      try {
        requireCurrentSession(input.ref, held);
        const result = await held.session.enterCode(otp.code);
        requireCurrentSession(input.ref, held);
        if (isDisconnectedSince(held.connectionGeneration)) {
          await closeSignInSession(input.ref, { signOut: true });
          throw notDone(DISCONNECTED);
        }
        if (result.outcome === "signedIn") {
          const signedIn: HeldSession = {
            ...held,
            onePasswordBinding: undefined,
            state: "signedIn",
          };
          sessions.set(input.ref, signedIn);
          await finishSignIn(input.ref, signedIn);
        } else if (isWaitingOutcome(result.outcome)) {
          if (sessions.get(input.ref) === held) {
            const next: HeldSession = {
              ...held,
              approval:
                result.outcome === "approvalNeeded"
                  ? result.approval
                  : undefined,
              onePasswordBinding:
                result.outcome === "codeNeeded" ? binding : undefined,
              state: result.outcome,
            };
            sessions.set(input.ref, next);
            trackWaitingSignIn(input.ref, next);
          }
        } else {
          await closeSignInSession(input.ref, { signOut: true });
        }
        return {
          ...result,
          why: scrubOpText(result.why, otp.secrets),
        };
      } catch (error: unknown) {
        throw scrubbedErrorOf(error, otp.secrets);
      }
    }
  );
};

/**
 * One-attempt explicit owner approval for a post-submit HTTPS GET redirect or uncertain account handoff.
 * Never changes saved matches or allows credentials to another origin.
 */
const approveSignInByHisWord = (
  input: ApproveSignInByHisWord
): Promise<SiteSignInResult> => {
  const held = sessions.get(input.ref);
  if (held?.state !== "approvalNeeded" || held.approval === undefined) {
    throw notDone("no sign-in on this card is waiting for approval.");
  }
  return withCardTurnLock(
    input.ref,
    "a sign-in for this card is already running.",
    async () => {
      const current = sessions.get(input.ref);
      const pending = current?.approval;
      if (
        current !== held ||
        current.state !== "approvalNeeded" ||
        pending === undefined
      ) {
        throw notDone("no sign-in on this card is waiting for approval.");
      }
      if (
        pending.kind !== input.approvalKind ||
        pending.targetOrigin !== input.targetOrigin
      ) {
        throw notDone(
          "that approval does not match the active sign-in request."
        );
      }
      // Consume immediately: strictly one attempt.
      current.approval = undefined;
      if (isDisconnectedSince(held.connectionGeneration)) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(DISCONNECTED);
      }
      const card = await readOpenRequestForOwner(input.ref).catch(
        async (error: unknown): Promise<never> => {
          await closeSignInSession(input.ref, { signOut: true });
          throw error;
        }
      );
      if (
        card.cardVersion !== held.cardVersion ||
        input.cardVersion !== held.cardVersion
      ) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(
          "the card changed since his form showed it: open it again."
        );
      }
      if (pending.kind === "uncertainAccount") {
        const confirmed = await held.session
          .confirmAccount()
          .catch(() => false);
        if (
          !confirmed ||
          sessions.get(input.ref) !== held ||
          isDisconnectedSince(held.connectionGeneration)
        ) {
          await closeSignInSession(input.ref, { signOut: true });
          throw notDone(
            "The session changed. Check the site before starting again."
          );
        }
        const signedIn: HeldSession = {
          ...held,
          approval: undefined,
          state: "signedIn",
        };
        sessions.set(input.ref, signedIn);
        await finishSignIn(input.ref, signedIn);
        return {
          outcome: "signedIn",
          why: "you confirmed this session",
        };
      }
      requireCurrentSession(input.ref, held);
      const result = await held.session.approveRedirect(pending.targetOrigin);
      requireCurrentSession(input.ref, held);
      if (isDisconnectedSince(held.connectionGeneration)) {
        await closeSignInSession(input.ref, { signOut: true });
        throw notDone(DISCONNECTED);
      }
      if (result.outcome === "signedIn") {
        const signedIn: HeldSession = {
          ...held,
          approval: undefined,
          state: "signedIn",
        };
        sessions.set(input.ref, signedIn);
        await finishSignIn(input.ref, signedIn);
      } else {
        await closeSignInSession(input.ref, { signOut: true });
      }
      return result;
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

export type {
  ApproveSignInByHisWord,
  OnePasswordCodeByHisWord,
  OnePasswordSignInByHisWord,
  SiteRead,
};
export {
  approveSignInByHisWord,
  closeOnePasswordSessions,
  closeSignInSession,
  connectOnePasswordByHisWord,
  disconnectOnePasswordByHisWord,
  enterCodeByHisWord,
  enterOnePasswordCodeByHisWord,
  listSignInMatchesByHisWord,
  readSignedInSite,
  signInByHisWord,
  signInWithOnePasswordByHisWord,
};
