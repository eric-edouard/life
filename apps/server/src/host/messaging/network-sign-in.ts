import { z } from "zod";
import { clock, MIN } from "../../core/clock";
import type { MatrixLoginStep as LoginStep } from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS, networkNamed } from "../../sources/shared/networks";

const {
  isBridgeAdded,
  readLogins,
  REFUSED,
  rememberForm,
  signInOf,
  startLogin,
  submitLoginStep,
} = matrixService;

import { pendingAppKeys } from "./app-keys";
import {
  afterLinked,
  ensureBridgeAdded,
  refuseBridges,
  saveAppKeys,
} from "./bridges";

// The Mac app's local sign-in to a messaging network (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`):
// one bridge login step per call, by the network's `loginFlow` (or `fallbackLoginFlow`), on loopback. Life keeps no
// login of its own: the app carries `loginId`, `stepId` and `type` between calls, and the answers live only in the call
// (never logged, never stored), but the one form a network remembers (`rememberForm`: LINE's email and password). A display-and-wait step's call to the bridge is held in `waits` so short HTTP polls
// observe QR scans / PIN confirmations without duplicating bridge calls.

/** An id the bridge gave, sent back in its URL's path: one segment, never `.` or `..`. */
const StepId = z.string().regex(/^(?!\.{1,2}$)[\w.:-]{1,200}$/u);

export const NetworkSignIn = z
  .object({
    answers: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        "The step's values by field id: app keys, a form's, or a cookie step's (cookies, headers, `extract_js` results); none for `display_and_wait`"
      ),
    flow: StepId.optional().describe(
      "Optional login flow override (must match the network's `loginFlow` or `fallbackLoginFlow`)"
    ),
    loginId: StepId.optional().describe("The `loginId` of the step answered"),
    network: z.enum(
      NETWORKS.map(
        (
          n
        ):
          | "whatsapp"
          | "telegram"
          | "line"
          | "instagram"
          | "messenger"
          | "linkedin" => n.name
      ) as [Network["name"]]
    ),
    stepId: StepId.optional().describe("The `stepId` of the step answered"),
    type: z
      .enum(["app_keys", "cookies", "display_and_wait", "user_input"])
      .optional()
      .describe("The `type` of the step answered"),
  })
  .strict();
type NetworkSignIn = z.infer<typeof NetworkSignIn>;

/** One step as the Mac app draws it: only what it draws, never the bridge's whole answer. */
const stepOf = (s: LoginStep, fallbackFlow?: string) => ({
  ...(s.cookies && {
    cookies: {
      extractJs: s.cookies.extract_js,
      fields: (s.cookies.fields ?? []).map((f) => ({
        id: f.id,
        required: f.required ?? false,
        sources: (f.sources ?? []).map((x) => ({
          cookieDomain: x.cookie_domain,
          name: x.name,
          requestUrlRegex: x.request_url_regex,
          type: x.type,
        })),
      })),
      url: s.cookies.url,
      userAgent: s.cookies.user_agent,
      waitForUrlPattern: s.cookies.wait_for_url_pattern,
    },
  }),
  ...(s.display_and_wait && {
    display: { data: s.display_and_wait.data, type: s.display_and_wait.type },
  }),
  ...(fallbackFlow ? { fallbackFlow } : {}),
  ...(s.user_input && {
    fields: (s.user_input.fields ?? []).map((f) => ({
      description: f.description,
      id: f.id,
      name: f.name ?? f.id,
      type: f.type,
    })),
  }),
  instructions: s.instructions,
  loginId: s.login_id,
  stepId: s.step_id,
  type: s.type,
});

/** How long one local HTTP request holds a display step's wait before answering `waiting`; and its progress pings. */
export const HOLD = { ms: 25_000, pingMs: 10_000 };
/** A wait nobody came back for is dropped: the bridge's own call ends at 10 minutes. */
const WAIT_KEPT = 15 * MIN;

/** The display steps' waits, by network and login: the bridge's answer to come, never his answers. */
const waits = new Map<
  string,
  { at: number; next: Promise<LoginStep>; stepId: string }
>();

/** What the bridge said, in his words: a refusal, a wait past its time, or a bridge that can't be reached. */
function refusalOf(e: unknown, n: Network) {
  const { message, name } = e as Error;
  if (message.startsWith("Not done:")) {
    return new Error(message);
  }
  if (name === "TimeoutError") {
    return new Error("Not done: that took too long. Try again.");
  }
  if (REFUSED.test(message)) {
    return new Error(`Not done: ${n.label} didn't accept that. Try again.`);
  }
  return new Error(
    `Not done: Life can't reach the ${n.label} bridge on your Mac right now.`
  );
}

/** Validates an optional flow override against the network's own primary and fallback login flows. */
function flowOf(n: Network, requested?: string) {
  if (!requested) {
    return n.loginFlow;
  }
  if (requested === n.loginFlow || requested === n.fallbackLoginFlow) {
    return requested;
  }
  throw new Error(`Not done: ${n.label} doesn't support that sign-in method.`);
}

/** The alternate flow to offer in the UI when the current flow isn't already the fallback. */
const fallbackFor = (n: Network, chosen: string) =>
  n.fallbackLoginFlow && chosen !== n.fallbackLoginFlow
    ? n.fallbackLoginFlow
    : undefined;

/** Only a network he must sign in (signed out, or never linked): never one whose login works, so no account is swapped. */
async function gate(n: Network) {
  if (!isBridgeAdded(n.name)) {
    throw new Error(`Not done: ${n.label} isn't added to Life on your Mac.`);
  }
  const logins = await readLogins(n.name).catch((e: unknown) => {
    throw refusalOf(e, n);
  });
  if (!signInOf(logins)) {
    throw new Error(`Not done: ${n.label} doesn't need signing in now.`);
  }
}

/** The bridge's next step; once it is `complete`, the network linked (`afterLinked`), whether or not he is still here. */
const linkedOf = (n: Network, step: Promise<LoginStep>) =>
  step.then(
    (s) => {
      if (s.type === "complete") {
        afterLinked(n);
      }
      return s;
    },
    (e: unknown) => {
      throw refusalOf(e, n);
    }
  );

/** The answer to the Mac app: the next step, or done (the network linked, its source on). */
const answerOf = (n: Network, step: LoginStep, fallbackFlow?: string) =>
  step.type === "complete"
    ? { network: n.name, status: "done" }
    : { status: "step", step: stepOf(step, fallbackFlow) };

/** A display step: its wait, started once, held for `HOLD.ms`; `waiting` while he has not scanned/confirmed yet. */
async function heldWait(
  n: Network,
  step: { login_id: string; step_id: string },
  report: (step: Record<string, unknown>) => void
) {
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
    : await readLogins(n.name).catch(() => undefined);
  if (logins && !signInOf(logins)) {
    return answerOf(n, { ...step, type: "complete" });
  }
  if (w?.stepId !== step.step_id) {
    const next = linkedOf(
      n,
      submitLoginStep(n.name, { ...step, type: "display_and_wait" }, {})
    );
    next.catch(() => undefined);
    w = { at: now, next, stepId: step.step_id };
    waits.set(key, w);
  }
  const pings = setInterval(() => report({ step: "waiting" }), HOLD.pingMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const settled = await Promise.race([
      w.next.then(
        (s) => ({ s }),
        (e: unknown) => ({ e })
      ),
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), HOLD.ms);
      }),
    ]);
    if (!settled) {
      return {
        loginId: step.login_id,
        status: "waiting",
        stepId: step.step_id,
      };
    }
    waits.delete(key);
    if ("e" in settled) {
      throw settled.e;
    }
    return answerOf(
      n,
      settled.s,
      settled.s.display_and_wait?.type === "qr"
        ? n.fallbackLoginFlow
        : undefined
    );
  } finally {
    clearInterval(pings);
    clearTimeout(timer);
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
    return;
  }
  return {
    status: "step" as const,
    step: {
      ...(fallbackFor(n, chosenFlow)
        ? { fallbackFlow: fallbackFor(n, chosenFlow) }
        : {}),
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

/** Optional dependency hooks for tests; production uses the real bridge helpers. */
export interface SignInDeps {
  ensureBridgeAdded?: typeof ensureBridgeAdded;
  pendingAppKeys?: typeof pendingAppKeys;
  saveAppKeys?: typeof saveAppKeys;
}

/**
 * Local host sign-in (`POST /network/sign-in`): `{network, flow?}` adds the bridge if needed, asks for `app_keys` if
 * pending, then starts its `loginFlow` (only while he must sign it in); with `loginId`, `stepId`, `type` and `answers`,
 * one step answered. The answer is the next step, `waiting` (ask again with the same step), or `done`.
 */
export async function signInToNetwork(
  a: NetworkSignIn,
  report: (step: Record<string, unknown>) => void = noop,
  deps: SignInDeps = {}
) {
  // Before any bridge is asked: on Windows none can be, so every call is refused in one clear line.
  refuseBridges();
  const n = networkNamed(a.network);
  const ensure = deps.ensureBridgeAdded ?? ensureBridgeAdded;
  const pendingOf = deps.pendingAppKeys ?? pendingAppKeys;
  const saveKeys = deps.saveAppKeys ?? saveAppKeys;
  if (!(a.loginId || a.stepId || a.type || a.answers)) {
    const chosen = flowOf(n, a.flow);
    if (!isBridgeAdded(n.name)) {
      await ensure(n).catch((e: unknown) => {
        throw refusalOf(e, n);
      });
    }
    const pending = await pendingOf(n).catch(() => []);
    if (pending.length > 0) {
      const step = appKeysStepOf(n, pending, chosen);
      if (step) {
        return step;
      }
    }
    await gate(n);
    return answerOf(
      n,
      await linkedOf(n, startLogin(n.name, chosen)),
      fallbackFor(n, chosen)
    );
  }
  if (!(a.loginId && a.stepId && a.type)) {
    throw new Error(
      "Not done: a step needs its `loginId`, `stepId` and `type`."
    );
  }
  if (a.type === "app_keys") {
    const chosen = flowOf(n, a.flow);
    await saveKeys(n, a.answers ?? {}).catch((e: unknown) => {
      throw refusalOf(e, n);
    });
    await gate(n);
    return answerOf(
      n,
      await linkedOf(n, startLogin(n.name, chosen)),
      fallbackFor(n, chosen)
    );
  }
  const step = { login_id: a.loginId, step_id: a.stepId };
  if (a.type === "display_and_wait") {
    return heldWait(n, step, report);
  }
  const next = await linkedOf(
    n,
    submitLoginStep(n.name, { ...step, type: a.type }, a.answers ?? {})
  );
  // Taken (the bridge moved on): the form LINE remembers is kept, so Life signs it back in itself next time.
  rememberForm(n, a.stepId, a.answers ?? {}, next);
  return answerOf(n, next);
}
