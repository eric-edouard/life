import { NO_SIGN_IN_BROWSER } from "../../core/chrome";
import { clock, MIN, realTime, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { abortError, isAbortError, throwIfAborted } from "../../core/proc";
import { notDone, Refused } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import type { MatrixLoginStep as LoginStep } from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { networkNamed } from "../../sources/shared/networks";
import { carriedAppKeys, carriedKeysFor, pendingAppKeys } from "./app-keys";
import type { BridgeStage } from "./bridges";
import {
  afterLinked,
  ensureBridgeAdded,
  hasCompleteBridgeSetup,
  saveAppKeys,
} from "./bridges";
import { followLinkingCode } from "./linking-code-taken";
import type {
  NetworkSignIn,
  PhoneNetworkReconnect,
  PhoneReconnectAnswer,
} from "./network-sign-in-steps";
import {
  alternateFlowFor,
  fallbackFor,
  flowOf,
  networkLoginStepOf as stepOf,
  otherWayOf,
  PHONE_RECONNECT_REFUSAL,
  phoneAnswerOf,
  phoneFlowOf,
} from "./network-sign-in-steps";
import { hasSignInBrowser, signInWithChrome } from "./sign-in-browser";

export {
  NetworkSignIn,
  PHONE_RECONNECT_REFUSAL,
  PHONE_REMOVE_REFUSAL,
  PhoneNetworkReconnect,
  PhoneNetworkRemove,
  removeMessagingNetwork,
  removeMessagingNetworkFromApp,
} from "./network-sign-in-steps";

const {
  isBridgeAdded,
  readLogins,
  REFUSED,
  rememberForm,
  signInOf,
  startLogin,
  submitLoginStep,
  submitRememberedForm,
} = matrixService;

// The Mac app's local sign-in to a messaging network (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`):
// one bridge login step per call, by the network's `loginFlow` (or `fallbackLoginFlow`), on loopback. Life keeps no
// login of its own: the app carries `loginId`, `stepId` and `type` between calls, and the answers live only in the call
// (never logged, never stored), but the one form a network remembers (`rememberForm`: LINE's email and password). A display-and-wait step's call to the bridge is held in `waits` so short HTTP polls
// observe QR scans / PIN confirmations without duplicating bridge calls.

/** How long one local HTTP request holds a display step's wait before answering `waiting`; and its progress pings. */
export const HOLD = { ms: 25_000, pingMs: 10_000 };
/**
 * How long a network has to finish linking once its app took the code (WhatsApp Web gives it the same minute, then shows
 * a new code), and how often Life looks whether it took it. A phone that can't finish tells no one but its own screen.
 */
export const LINKING = { finishMs: MIN, lookMs: 2 * SECOND };
/** A wait nobody came back for is dropped: the bridge's own call ends at 10 minutes. */
const WAIT_KEPT = 15 * MIN;

/** The display steps' waits, by network and login: the bridge's answer to come, never his answers. */
const waits = new Map<
  string,
  {
    at: number;
    codeTakenAt?: () => number | undefined;
    next: Promise<LoginStep>;
    stepId: string;
  }
>();

/** What the bridge said, in his words: a refusal, a wait past its time, or a bridge that can't be reached. Caller aborts pass through untouched. */
function refusalOf(e: unknown, n: Network) {
  if (isAbortError(e) || e instanceof Refused) {
    return e;
  }
  const { message, name } = e instanceof Error ? e : { message: "", name: "" };
  if (name === "TimeoutError") {
    return notDone("that took too long. Try again.");
  }
  if (REFUSED.test(message)) {
    return notDone(`${n.label} didn't accept that. Try again.`);
  }
  return notDone(`Life can't reach the ${n.label} bridge right now.`);
}

/** The network's app took the code and never linked: said as it is, with the way that does not need a code. */
const codeStalled = (n: Network) =>
  notDone(
    `${n.label} took the code but didn't finish linking. Scan the QR code in Life on your computer instead, with ${n.label} on your phone.`
  );

/** Whether an added network must be signed in (signed out, or never linked); one not added is refused. */
async function readNeedsSignIn(n: Network, signal?: AbortSignal) {
  if (!isBridgeAdded(n.name)) {
    throw notDone(`${n.label} isn't added to Life on your computer.`);
  }
  const logins = await readLogins(n.name, signal).catch((error: unknown) => {
    throw refusalOf(error, n);
  });
  return Boolean(signInOf(logins));
}

/** Already signed in, the answer is done and no login starts, so no account is swapped. */
const alreadyLinked = (n: Network) => {
  afterLinked(n);
  return { network: n.name, status: "done" as const };
};

/** The run step of each reason a bridge gives for a link that failed through no act of his. */
const LINK_FAILURES = new Map<unknown, string>([
  ["FI.MAU.BRIDGE.LOGIN_DISCONNECTED", "bridge.link.disconnected"],
  ["FI.MAU.WHATSAPP.CLIENT_OUTDATED", "bridge.link.client-outdated"],
  ["FI.MAU.WHATSAPP.LOGIN_UNEXPECTED_EVENT", "bridge.link.disconnected"],
  ["FI.MAU.WHATSAPP.PAIR_ERROR", "bridge.link.pairing-failed"],
  ["FI.MAU.WHATSAPP.RATE_LIMITED", "bridge.link.rate-limited"],
]);

/** The run step a login error of the bridge's is logged under; none for his own slips (a wrong number, a code left to expire). */
const linkFailureOf = (error: unknown) =>
  error instanceof Error
    ? (LINK_FAILURES.get(error.cause) ??
      (/^5\d\d /u.test(error.message) ? "bridge.link" : undefined))
    : undefined;

/** What a code of the bridge's looks like: anything else may be words that name an account, and is not logged. */
const BRIDGE_CODE = /^[A-Z_.]+$/u;

/**
 * Logs why a link failed, once the bridge ends it: its own reason, by its code alone, else that the app took the linking
 * code (`isCodeTaken`) and never linked. Never while the link may still finish.
 */
const logLinkFailure = (error: unknown, n: Network, isCodeTaken: boolean) => {
  const reason = linkFailureOf(error);
  if (reason === undefined && !isCodeTaken) {
    return;
  }
  const code = error instanceof Error ? error.cause : undefined;
  log("run.error", {
    bridge: n.ref,
    error:
      typeof code === "string" && BRIDGE_CODE.test(code)
        ? code
        : "No code from the bridge",
    network: n.name,
    step: reason ?? "bridge.linking-code",
  });
};

/** The steps Life can show. A bridge may ask for another, such as a passkey, which no app of Life's can draw. */
const KNOWN_STEPS = new Set<string>([
  "complete",
  "cookies",
  "display_and_wait",
  "user_input",
] satisfies LoginStep["type"][]);

/** The bridge's next step; once it is `complete`, the network linked (`afterLinked`), whether or not he is still here. */
const linkedOf = (
  n: Network,
  step: Promise<LoginStep>,
  codeTakenAt?: () => number | undefined
) =>
  step.then(
    (s) => {
      if (!KNOWN_STEPS.has(s.type)) {
        log("run.error", {
          bridge: n.ref,
          error: "The bridge asked for a kind of step Life doesn't know",
          network: n.name,
          step: "bridge.link.unknown-step",
        });
        throw notDone(
          `${n.label} asked for a step this version of Life can't do yet.`
        );
      }
      if (s.type === "complete") {
        afterLinked(n);
      }
      return s;
    },
    (error: unknown) => {
      logLinkFailure(error, n, codeTakenAt?.() !== undefined);
      throw refusalOf(error, n);
    }
  );

/** The answer to the Mac app: the next step, or done (the network linked, its source on). */
const answerOf = (n: Network, step: LoginStep, fallbackFlow?: string) =>
  step.type === "complete"
    ? { network: n.name, status: "done" }
    : { status: "step", step: stepOf(step, fallbackFlow) };

/** A display step: its wait, started once, held for `HOLD.ms`; `waiting` while he has not scanned/confirmed yet. */
async function heldWait<A>(
  n: Network,
  step: Pick<LoginStep, "login_id" | "step_id">,
  report: (step: { step: "waiting" }) => void,
  format: (n: Network, next: LoginStep, fallbackFlow?: string) => A,
  signal?: AbortSignal
): Promise<A | { loginId: string; status: "waiting"; stepId: string }> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  const now = clock().getTime();
  for (const [k, w] of waits) {
    if (now - w.at > WAIT_KEPT) {
      waits.delete(k);
    }
  }
  const key = `${n.name}/${step.login_id}`;
  let w = waits.get(key);
  // Back after the wait was dropped: linked meanwhile (its step answered while he was away) is done.
  const logins = w
    ? undefined
    : await readLogins(n.name, signal).catch((error: unknown) => {
        if (!isAbortError(error)) {
          log("run.error", {
            ...errorOf(error),
            network: n.name,
            step: "bridge.wait-logins",
          });
        }
        return undefined;
      });
  throwIfAborted(signal);
  if (logins && !signInOf(logins)) {
    afterLinked(n);
    return format(n, { ...step, type: "complete" });
  }
  if (w?.stepId !== step.step_id) {
    const codeTakenAt =
      n.linkingCode?.stepId === step.step_id ? followLinkingCode(n) : undefined;
    const next = linkedOf(
      n,
      submitLoginStep(n.name, { ...step, type: "display_and_wait" }, {}),
      codeTakenAt
    );
    // Rejection is observed when `Promise.race` consumes `w.next`; attach a handler so an unconsumed wait never triggers unhandled rejection.
    next.catch((error: unknown) => {
      log("run.error", {
        ...errorOf(error),
        network: n.name,
        step: "bridge.wait-next",
      });
    });
    w = {
      at: now,
      ...(codeTakenAt ? { codeTakenAt } : {}),
      next,
      stepId: step.step_id,
    };
    waits.set(key, w);
  }
  const pings = setInterval(() => report({ step: "waiting" }), HOLD.pingMs);
  const { codeTakenAt } = w;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looks: ReturnType<typeof setInterval> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const settled = await Promise.race([
      w.next.then(
        (s) => ({ s }),
        (error: unknown) => ({ e: error })
      ),
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), HOLD.ms);
      }),
      ...(codeTakenAt
        ? [
            new Promise<{ stalled: true }>((done) => {
              // Never at once: a link that finished while he was away is told first.
              looks = setInterval(() => {
                const at = codeTakenAt();
                if (at !== undefined && realTime() - at >= LINKING.finishMs) {
                  done({ stalled: true });
                }
              }, LINKING.lookMs);
            }),
          ]
        : []),
      ...(signal
        ? [
            new Promise<{ aborted: true }>((done) => {
              onAbort = () => done({ aborted: true });
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          ]
        : []),
    ]);
    if (settled && "aborted" in settled) {
      throw abortError();
    }
    if (!settled) {
      return {
        loginId: step.login_id,
        status: "waiting",
        stepId: step.step_id,
      };
    }
    waits.delete(key);
    // The bridge gives up by itself too, mostly saying only that it timed out. Whatever it says, the QR code is what he
    // can do next; its reason is logged (`linkedOf`).
    if (
      "stalled" in settled ||
      ("e" in settled && codeTakenAt?.() !== undefined)
    ) {
      throw codeStalled(n);
    }
    if ("e" in settled) {
      throw settled.e;
    }
    return format(n, settled.s, otherWayOf(n, settled.s));
  } finally {
    clearInterval(pings);
    clearInterval(looks);
    clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

/** Synthesizes the `app_keys` step when a bridge (Telegram) needs user-supplied API credentials before it can start. */
const appKeyFieldType = (isSecret: boolean, isNumber: boolean) => {
  if (isSecret) {
    return "password";
  }
  return isNumber ? "number" : "text";
};

const noop = () => undefined;

function appKeysStepOf(
  n: Network,
  pending: { isNumber: boolean; path: string }[],
  chosenFlow: string
) {
  const keys = n.appKeys;
  if (!keys) {
    return undefined;
  }
  const alternate = fallbackFor(n, chosenFlow);
  return {
    status: "step" as const,
    step: {
      ...(alternate === undefined ? {} : { fallbackFlow: alternate }),
      fields: pending.map(({ isNumber, path }) => ({
        id: path,
        name: path.split(".").pop() ?? path,
        type: appKeyFieldType(keys.secret.includes(path), isNumber),
      })),
      instructions: `${n.label} needs your own keys from ${keys.opens}. ${keys.hint}`,
      loginId: "app_keys",
      opens: keys.opens,
      stepId: "app_keys",
      type: "app_keys" as const,
    },
  };
}

/** Live progress stage tokens emitted during local messaging sign-in. */
export type SignInStage =
  | BridgeStage
  | "starting_login"
  | "opening_browser"
  | "waiting_in_chrome"
  | "verifying";

/** Cancellation signal and stage callback for `signInToNetwork`. */
export interface SignInOptions {
  onStage?: (stage: SignInStage) => void;
  signal?: AbortSignal;
}

/** Optional dependency hooks for tests; production uses the real bridge helpers. */
interface BringUpDeps {
  carriedAppKeys?: typeof carriedAppKeys;
  ensureBridgeAdded?: typeof ensureBridgeAdded;
  hasCompleteBridgeSetup?: typeof hasCompleteBridgeSetup;
  hasSignInBrowser?: typeof hasSignInBrowser;
  pendingAppKeys?: typeof pendingAppKeys;
  saveAppKeys?: typeof saveAppKeys;
  signInWithChrome?: typeof signInWithChrome;
}

export type SignInDeps = BringUpDeps;

/**
 * Completes any `cookies` steps in Life's isolated external Chrome window (Mac default for Instagram, Messenger,
 * LinkedIn) so passkeys and autofill work outside WKWebView while cookies stay strictly off the UI process.
 */
async function resolveExternalBrowserSteps(
  n: Network,
  initial: LoginStep,
  fallbackFlow: string | undefined,
  deps: SignInDeps,
  options: SignInOptions
) {
  const { onStage, signal } = options;
  let step = initial;
  while (step.type === "cookies" && step.cookies !== undefined) {
    const hasBrowser = deps.hasSignInBrowser ?? hasSignInBrowser;
    const openChrome = deps.signInWithChrome ?? signInWithChrome;
    if (!hasBrowser()) {
      throw notDone(
        `${n.label} sign-in needs Google Chrome on this computer. ${NO_SIGN_IN_BROWSER}`
      );
    }
    onStage?.("opening_browser");
    onStage?.("waiting_in_chrome");
    let answers: Map<string, string>;
    try {
      answers = await openChrome(
        step.cookies,
        signal ?? new AbortController().signal
      );
    } catch (error) {
      if (isAbortError(error) || signal?.aborted === true) {
        throw abortError();
      }
      const message = error instanceof Error ? error.message : "";
      if (/closed before the sign-in finished/iu.test(message)) {
        throw notDone(
          "Sign-in was cancelled when the Chrome window closed. Try again when you’re ready."
        );
      }
      throw notDone(
        message === ""
          ? `The Chrome sign-in window for ${n.label} didn’t finish. Try again.`
          : message
      );
    }
    throwIfAborted(signal);
    onStage?.("verifying");
    step = await linkedOf(
      n,
      submitLoginStep(
        n.name,
        { login_id: step.login_id, step_id: step.step_id, type: "cookies" },
        Object.fromEntries(answers),
        signal
      )
    );
  }
  return answerOf(n, step, fallbackFlow);
}

/** Bridge step identifier in the bridgev2 wire shape. */
const loginStepKey = (
  loginId: string,
  stepId: string
): Pick<LoginStep, "login_id" | "step_id"> => ({
  login_id: loginId,
  step_id: stepId,
});

/** Adds `n`'s bridge where it isn't yet: the keys it still waits for, else whether he must sign in. */
const bringUpBridge = async (
  n: Network,
  deps: BringUpDeps,
  { onStage, signal }: SignInOptions
) => {
  const ensure = deps.ensureBridgeAdded ?? ensureBridgeAdded;
  const isComplete = deps.hasCompleteBridgeSetup ?? hasCompleteBridgeSetup;
  const pendingOf = deps.pendingAppKeys ?? pendingAppKeys;
  const wasConfigured = isComplete(n);
  if (!wasConfigured) {
    await ensure(n, { onStage, signal }).catch((error: unknown) => {
      throw refusalOf(error, n);
    });
  }
  let pending = await pendingOf(n).catch(() => []);
  const carried = carriedKeysFor(n, pending, deps.carriedAppKeys);
  if (carried) {
    await (deps.saveAppKeys ?? saveAppKeys)(n, carried, {
      onStage,
      signal,
    }).catch((error: unknown) => {
      throw refusalOf(error, n);
    });
    pending = [];
  }
  if (pending.length > 0) {
    return { needsSignIn: true, pending };
  }
  try {
    return { needsSignIn: await readNeedsSignIn(n, signal), pending };
  } catch (error) {
    if (isAbortError(error) || !wasConfigured) {
      throw error;
    }
    // Config and registration already existed from an interrupted setup before readiness completed: finish starting under bridges.lock.
    await ensure(n, { onStage, signal }).catch((ensureError: unknown) => {
      throw refusalOf(ensureError, n);
    });
    return { needsSignIn: await readNeedsSignIn(n, signal), pending };
  }
};

const startInitialNetworkSignIn = async (
  n: Network,
  flow: string | undefined,
  useExternalBrowser: boolean,
  deps: SignInDeps,
  options: SignInOptions
) => {
  const { onStage, signal } = options;
  const chosen = flowOf(n, flow);
  const { needsSignIn, pending } = await bringUpBridge(n, deps, options);
  const keysStep =
    pending.length > 0 ? appKeysStepOf(n, pending, chosen) : undefined;
  if (keysStep) {
    return keysStep;
  }
  if (!needsSignIn) {
    return alreadyLinked(n);
  }
  onStage?.("starting_login");
  const first = await linkedOf(n, startLogin(n.name, chosen, signal));
  const fallback = fallbackFor(n, chosen);
  if (useExternalBrowser && first.type === "cookies") {
    return await resolveExternalBrowserSteps(n, first, fallback, deps, options);
  }
  return answerOf(n, first, fallback);
};

const submitAppKeysSignInStep = async (
  n: Network,
  a: NetworkSignIn,
  deps: SignInDeps,
  options: SignInOptions
) => {
  const { onStage, signal } = options;
  const saveKeys = deps.saveAppKeys ?? saveAppKeys;
  const chosen = flowOf(n, a.flow);
  await saveKeys(n, a.answers ?? {}, { onStage, signal }).catch(
    (error: unknown) => {
      throw refusalOf(error, n);
    }
  );
  if (!(await readNeedsSignIn(n, signal))) {
    return alreadyLinked(n);
  }
  onStage?.("starting_login");
  const first = await linkedOf(n, startLogin(n.name, chosen, signal));
  const fallback = fallbackFor(n, chosen);
  if (a.useExternalBrowser === true && first.type === "cookies") {
    return await resolveExternalBrowserSteps(n, first, fallback, deps, options);
  }
  return answerOf(n, first, fallback);
};

/**
 * Local host sign-in (`POST /network/sign-in`): `{network, flow?}` adds the bridge if needed (or finishes starting it
 * when a previous attempt wrote config before readiness completed), asks for `app_keys` if pending, then starts its
 * `loginFlow` (only while he must sign it in, else `done`); with `loginId`, `stepId`, `type` and `answers`, one step
 * answered. The answer is the next step, `waiting` (ask again with the same step), or `done`.
 */
export async function signInToNetwork(
  a: NetworkSignIn,
  report: (step: Record<string, unknown>) => void = noop,
  deps: SignInDeps = {},
  options: SignInOptions = {}
) {
  const { signal } = options;
  if (signal?.aborted === true) {
    throw abortError();
  }
  const n = networkNamed(a.network);
  if (
    a.loginId === undefined &&
    a.stepId === undefined &&
    a.type === undefined &&
    a.answers === undefined
  ) {
    return await startInitialNetworkSignIn(
      n,
      a.flow,
      a.useExternalBrowser === true,
      deps,
      options
    );
  }
  if (
    a.loginId === undefined ||
    a.stepId === undefined ||
    a.type === undefined
  ) {
    throw notDone("a step needs its `loginId`, `stepId` and `type`.");
  }
  if (a.type === "app_keys") {
    return await submitAppKeysSignInStep(n, a, deps, options);
  }
  const step = loginStepKey(a.loginId, a.stepId);
  if (a.type === "display_and_wait") {
    return await heldWait(n, step, report, answerOf, signal);
  }
  const next = await linkedOf(
    n,
    submitLoginStep(n.name, { ...step, type: a.type }, a.answers ?? {}, signal)
  );
  // Taken (the bridge moved on): the form LINE remembers is kept, so Life signs it back in itself next time.
  rememberForm(n, a.stepId, a.answers ?? {}, next);
  if (a.useExternalBrowser === true && next.type === "cookies") {
    return await resolveExternalBrowserSteps(n, next, undefined, deps, options);
  }
  return answerOf(n, next, otherWayOf(n, next));
}

/** Optional dependency hooks for phone reconnect tests. */
export interface PhoneReconnectDeps extends BringUpDeps {
  submitRememberedForm?: typeof submitRememberedForm;
}

/** Submits a network's remembered Mac form on loopback when `first` is `n.remembersForm`; if missing or refused, returns `first` so he can enter it on his phone. */
const resolveRememberedStep = async (
  n: Network,
  first: LoginStep,
  submitSaved: typeof submitRememberedForm
): Promise<LoginStep> => {
  if (n.remembersForm === undefined || first.step_id !== n.remembersForm) {
    return first;
  }
  const submitted = await submitSaved(n, first).catch((error: unknown) => {
    throw refusalOf(error, n);
  });
  if (submitted.outcome === "step") {
    return await linkedOf(n, Promise.resolve(submitted.step));
  }
  if (submitted.outcome === "transient") {
    throw notDone(`${n.label} couldn't be reached right now. Try again.`);
  }
  return first;
};

/** Starts a sign-in from the phone: adds the bridge first where it isn't yet, unless it waits for his own keys. */
const startPhoneReconnect = async (
  n: Network,
  requestedFlow: string | undefined,
  report: (step: { step: "waiting" }) => void,
  deps: PhoneReconnectDeps
): Promise<PhoneReconnectAnswer> => {
  const submitSaved = deps.submitRememberedForm ?? submitRememberedForm;
  const isComplete = deps.hasCompleteBridgeSetup ?? hasCompleteBridgeSetup;
  const needsKeys = notDone(
    `${n.label} needs its setup keys on your computer first.`
  );
  // Nothing is installed for an app that could not go on from here.
  const carried = (deps.carriedAppKeys ?? carriedAppKeys)(n);
  if (n.appKeys !== undefined && carried === undefined && !isComplete(n)) {
    throw needsKeys;
  }
  const chosen = phoneFlowOf(n, requestedFlow);
  // The first app downloads its server: minutes, longer than the phone waits without a word.
  const pings = setInterval(() => report({ step: "waiting" }), HOLD.pingMs);
  const { needsSignIn, pending } = await bringUpBridge(n, deps, {}).finally(
    () => clearInterval(pings)
  );
  if (pending.length > 0) {
    throw needsKeys;
  }
  if (!needsSignIn) {
    return alreadyLinked(n);
  }
  const started = await linkedOf(n, startLogin(n.name, chosen));
  const step = await resolveRememberedStep(n, started, submitSaved);
  return phoneAnswerOf(n, step, alternateFlowFor(n, chosen));
};

/** Advances one `user_input`, `cookies` or `display_and_wait` step during a phone bridge reconnect. */
const advancePhoneReconnect = async (
  n: Network,
  a: PhoneNetworkReconnect,
  report: (step: { step: "waiting" }) => void
): Promise<PhoneReconnectAnswer> => {
  if (
    a.loginId === undefined ||
    a.stepId === undefined ||
    a.type === undefined
  ) {
    throw notDone("a step needs its `loginId`, `stepId` and `type`.");
  }
  const step = loginStepKey(a.loginId, a.stepId);
  if (a.type === "display_and_wait") {
    return await heldWait(n, step, report, phoneAnswerOf);
  }
  const answers = a.answers ?? {};
  const next = await linkedOf(
    n,
    submitLoginStep(n.name, { ...step, type: a.type }, answers)
  );
  rememberForm(n, a.stepId, answers, next);
  return phoneAnswerOf(n, next, otherWayOf(n, next));
};

/**
 * Phone-only messaging sign-in (`reconnect_messaging_network`, his decisions of 17, 19 & 23 Dec 2026): signs in to a
 * network that needs it, adding its bridge first where it isn't yet, from his phone or Mac app alone (`isOwnersApp`).
 * Never accepts app keys or swaps a working login; answers live only in memory on loopback (except LINE's
 * remembered form, kept mode 600 like local sign-in).
 */
export const reconnectMessagingNetwork = async (
  a: PhoneNetworkReconnect,
  by: { isOwnersApp: boolean },
  report: (step: { step: "waiting" }) => void = noop,
  deps: PhoneReconnectDeps = {}
): Promise<PhoneReconnectAnswer> => {
  if (!by.isOwnersApp) {
    throw new Refused("not_done", PHONE_RECONNECT_REFUSAL);
  }
  refuseOutwardInCopy("reconnecting a messaging network");
  const n = networkNamed(a.network);
  const hasStepFields =
    a.loginId !== undefined ||
    a.stepId !== undefined ||
    a.type !== undefined ||
    a.answers !== undefined;
  return hasStepFields
    ? await advancePhoneReconnect(n, a, report)
    : await startPhoneReconnect(n, a.flow, report, deps);
};
