import { z } from "zod";

import { forgetCached } from "../../core/cached";
import { notDone, Refused } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import type {
  MatrixCookieStep,
  MatrixLoginStep as LoginStep,
} from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS, networkNamed } from "../../sources/shared/networks";
import { forgetSignIn } from "../health/networks-to-sign-in";
import { hostPlatform } from "../platform/host-platform";
import { forgetBridgeChecks } from "./bridge-check";
import { changeBridgeSource, inBridgeTurn, removeBridge } from "./bridges";

const { forgetForm, pinFromInstructions, unlinkBridge } = matrixService;

/** An id the bridge gave, sent back in its URL's path: one segment, never `.` or `..`. */
const StepId = z.string().regex(/^(?!\.{1,2}$)[\w.:-]{1,200}$/u);

/** The valid messaging bridge names, in NETWORKS order. */
const NETWORK_NAMES: [Network["name"], ...Network["name"][]] = [
  NETWORKS[0].name,
  ...NETWORKS.slice(1).map((n): Network["name"] => n.name),
];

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
    network: z.enum(NETWORK_NAMES),
    stepId: StepId.optional().describe("The `stepId` of the step answered"),
    type: z
      .enum(["app_keys", "cookies", "display_and_wait", "user_input"])
      .optional()
      .describe("The `type` of the step answered"),
    useExternalBrowser: z
      .boolean()
      .optional()
      .describe(
        "When true (Mac default), handles `cookies` steps in Life's isolated external Chrome window instead of returning cookies to an embedded web view"
      ),
  })
  .strict();
export type NetworkSignIn = z.infer<typeof NetworkSignIn>;

/**
 * The phone's bridge reconnect input (`reconnect_messaging_network`): same step protocol as local sign-in, restricted
 * to `cookies`, `display_and_wait` and `user_input` steps (never `app_keys`).
 */
export const PhoneNetworkReconnect = z
  .object({
    answers: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        "Step values by field id (phone number, one-time login code, email/password, or in-memory web session cookies/headers/extract_js); none for `display_and_wait`"
      ),
    flow: StepId.optional().describe(
      "Optional login flow (`phone` or `qr`, matching the network's supported flows)"
    ),
    loginId: StepId.optional().describe("The `loginId` of the step answered"),
    network: z
      .enum(NETWORK_NAMES)
      .describe("The messaging network to reconnect"),
    stepId: StepId.optional().describe("The `stepId` of the step answered"),
    type: z
      .enum(["cookies", "display_and_wait", "user_input"])
      .optional()
      .describe("The `type` of the step answered"),
  })
  .strict();
export type PhoneNetworkReconnect = z.infer<typeof PhoneNetworkReconnect>;

export const PHONE_RECONNECT_REFUSAL =
  "Not done: reconnecting a messaging network comes only from his phone or Mac app.";

export const PhoneNetworkRemove = z
  .object({
    confirmed: z
      .literal(true)
      .describe("Explicit owner confirmation before removing the bridge"),
    network: z.enum(NETWORK_NAMES).describe("The messaging network to remove"),
  })
  .strict();
export type PhoneNetworkRemove = z.infer<typeof PhoneNetworkRemove>;

export const PHONE_REMOVE_REFUSAL =
  "Not done: removing a messaging network comes only from his phone or Mac app.";

/** Wire schema of a `cookies` step for Mac, iPhone, and Windows setup sign-in. */
export const CookieStepWire = z.object({
  extractJs: z.string().optional(),
  fields: z.array(
    z.object({
      id: z.string(),
      required: z.boolean(),
      sources: z.array(
        z.object({
          cookieDomain: z.string().optional(),
          name: z.string(),
          requestUrlRegex: z.string().optional(),
          type: z.string(),
        })
      ),
    })
  ),
  url: z.string().optional(),
  userAgent: z.string().optional(),
  waitForUrlPattern: z.string().optional(),
});
export type CookieStepWire = z.infer<typeof CookieStepWire>;

/** One step emitted on the `POST /network/sign-in` wire stream. */
const NetworkSignInStepWire = z.looseObject({
  cookies: CookieStepWire.optional(),
  display: z
    .object({ data: z.string().optional(), type: z.string().optional() })
    .optional(),
  loginId: z.string(),
  stepId: z.string(),
  type: z.string(),
});

/** One NDJSON line emitted by `POST /network/sign-in`. */
export const NetworkSignInStreamLine = z.union([
  z.object({ stage: z.string() }),
  z.object({ error: z.string() }),
  z.object({ status: z.literal("step"), step: NetworkSignInStepWire }),
  z.object({ status: z.enum(["done", "waiting"]) }),
]);
export type NetworkSignInStreamLine = z.infer<typeof NetworkSignInStreamLine>;

export const cookiesOf = (cookies: MatrixCookieStep): CookieStepWire => ({
  ...(cookies.extract_js === undefined
    ? {}
    : { extractJs: cookies.extract_js }),
  fields: (cookies.fields ?? []).map((f) => ({
    id: f.id,
    required: f.required ?? false,
    sources: (f.sources ?? []).map((x) => ({
      ...(x.cookie_domain === undefined
        ? {}
        : { cookieDomain: x.cookie_domain }),
      name: x.name,
      ...(x.request_url_regex === undefined
        ? {}
        : { requestUrlRegex: x.request_url_regex }),
      type: x.type,
    })),
  })),
  ...(cookies.url === undefined ? {} : { url: cookies.url }),
  ...(cookies.user_agent === undefined
    ? {}
    : { userAgent: cookies.user_agent }),
  ...(cookies.wait_for_url_pattern === undefined
    ? {}
    : { waitForUrlPattern: cookies.wait_for_url_pattern }),
});

/** Inverse of `cookiesOf`: converts a wire `CookieStepWire` back to `MatrixCookieStep` for `signInWithChrome`. Pure. */
export const matrixCookieStepOf = (wire: CookieStepWire): MatrixCookieStep => ({
  ...(wire.extractJs === undefined ? {} : { extract_js: wire.extractJs }),
  fields: wire.fields.map(({ id, required, sources }) => ({
    id,
    required,
    sources: sources.map((s) => ({
      ...(s.cookieDomain === undefined
        ? {}
        : { cookie_domain: s.cookieDomain }),
      name: s.name,
      ...(s.requestUrlRegex === undefined
        ? {}
        : { request_url_regex: s.requestUrlRegex }),
      type: s.type,
    })),
  })),
  ...(wire.url === undefined ? {} : { url: wire.url }),
  ...(wire.userAgent === undefined ? {} : { user_agent: wire.userAgent }),
  ...(wire.waitForUrlPattern === undefined
    ? {}
    : { wait_for_url_pattern: wire.waitForUrlPattern }),
});

/** One step as the Mac app draws it: only what it draws, never the bridge's whole answer. */
export const networkLoginStepOf = (s: LoginStep, fallbackFlow?: string) => ({
  ...(s.cookies && { cookies: cookiesOf(s.cookies) }),
  ...(s.display_and_wait && {
    display: { data: s.display_and_wait.data, type: s.display_and_wait.type },
  }),
  ...(fallbackFlow === undefined ? {} : { fallbackFlow }),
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

/** Validates an optional flow override against the network's own primary and fallback login flows. */
export function flowOf(n: Network, requested?: string) {
  if (requested === undefined) {
    return n.loginFlow;
  }
  if (requested === n.loginFlow || requested === n.fallbackLoginFlow) {
    return requested;
  }
  throw notDone(`${n.label} doesn't support that sign-in method.`);
}

/** The alternate flow to offer in the UI when the current flow isn't already the fallback. */
export const fallbackFor = (n: Network, chosen: string) =>
  n.fallbackLoginFlow !== undefined && chosen !== n.fallbackLoginFlow
    ? n.fallbackLoginFlow
    : undefined;

/** The other way in beside what a step shows: the phone number beside a QR code, the QR code beside a linking code. */
export const otherWayOf = (n: Network, step: LoginStep) => {
  if (n.fallbackLoginFlow === undefined) {
    return undefined;
  }
  const shown = step.display_and_wait?.type;
  if (shown === "qr") {
    return n.fallbackLoginFlow;
  }
  return shown === "code" ? n.loginFlow : undefined;
};

/** Default phone flow prefers `phone` (linking code works on the same phone where the messenger runs), else `loginFlow`. */
export const phoneFlowOf = (n: Network, requested?: string): string => {
  if (requested !== undefined) {
    return flowOf(n, requested);
  }
  return n.fallbackLoginFlow === "phone" ? n.fallbackLoginFlow : n.loginFlow;
};

/** The other supported flow to offer on the phone when a network has both (`phone` <-> `qr`). */
export const alternateFlowFor = (
  n: Network,
  chosen: string
): string | undefined => {
  if (n.fallbackLoginFlow === undefined) {
    return undefined;
  }
  return chosen === n.loginFlow ? n.fallbackLoginFlow : n.loginFlow;
};

/** Display payload for the phone, promoting a trailing numeric PIN in instructions (LINE) into a copyable `code`. */
const phoneDisplayOf = (
  step: LoginStep
): { data?: string; type?: string } | undefined => {
  const rawDisplay = step.display_and_wait;
  const hasData = rawDisplay?.data !== undefined && rawDisplay.data !== "";
  const extractedPin =
    hasData || step.instructions === undefined
      ? undefined
      : pinFromInstructions(step.instructions);
  if (extractedPin !== undefined) {
    return { data: extractedPin, type: "code" };
  }
  if (rawDisplay === undefined) {
    return undefined;
  }
  return {
    ...(rawDisplay.data === undefined ? {} : { data: rawDisplay.data }),
    ...(rawDisplay.type === undefined ? {} : { type: rawDisplay.type }),
  };
};

/** Answer shape returned by `reconnectMessagingNetwork`. */
export type PhoneReconnectAnswer =
  | { network: Network["name"]; status: "done" }
  | { loginId: string; status: "waiting"; stepId: string }
  | {
      status: "step";
      step: {
        cookies?: CookieStepWire;
        display?: { data?: string; type?: string };
        fallbackFlow?: string;
        fields?: {
          description?: string;
          id: string;
          name: string;
          type?: string;
        }[];
        instructions?: string;
        loginId: string;
        stepId: string;
        type: "cookies" | "display_and_wait" | "user_input";
      };
    };

/** One input field in the phone wire shape. */
interface PhoneInputField {
  description?: string;
  id: string;
  name: string;
  type?: string;
}

/** Builds one phone input field without object spread inside `.map`. */
const phoneFieldOf = (f: {
  description?: string;
  id: string;
  name?: string;
  type?: string;
}): PhoneInputField => {
  const out: PhoneInputField = { id: f.id, name: f.name ?? f.id };
  if (f.description !== undefined) {
    out.description = f.description;
  }
  if (f.type !== undefined) {
    out.type = f.type;
  }
  return out;
};

/** Formats a `user_input` step for the phone connector (including 2FA password and LINE email/password steps). */
const phoneUserInputOf = (
  step: LoginStep,
  fallbackFlow?: string
): PhoneReconnectAnswer => {
  const fields = step.user_input?.fields ?? [];
  return {
    status: "step" as const,
    step: {
      ...(fallbackFlow === undefined ? {} : { fallbackFlow }),
      fields: fields.map(phoneFieldOf),
      ...(step.instructions === undefined
        ? {}
        : { instructions: step.instructions }),
      loginId: step.login_id,
      stepId: step.step_id,
      type: "user_input" as const,
    },
  };
};

/**
 * Formats one bridge step for the phone connector: supports `cookies`, `user_input`, and `display_and_wait`, and
 * normalizes a trailing PIN in bridge instructions (LINE) into a copyable `code` display.
 */
export const phoneAnswerOf = (
  n: Network,
  step: LoginStep,
  fallbackFlow?: string
): PhoneReconnectAnswer => {
  if (step.type === "complete") {
    return { network: n.name, status: "done" as const };
  }
  if (step.type === "cookies") {
    if (step.cookies?.url === undefined || step.cookies.url === "") {
      throw notDone(`${n.label} returned an incomplete browser sign-in step.`);
    }
    return {
      status: "step" as const,
      step: {
        cookies: cookiesOf(step.cookies),
        ...(fallbackFlow === undefined ? {} : { fallbackFlow }),
        ...(step.instructions === undefined
          ? {}
          : { instructions: step.instructions }),
        loginId: step.login_id,
        stepId: step.step_id,
        type: "cookies" as const,
      },
    };
  }
  if (step.type === "user_input") {
    return phoneUserInputOf(step, fallbackFlow);
  }
  const display = phoneDisplayOf(step);
  return {
    status: "step" as const,
    step: {
      ...(display === undefined ? {} : { display }),
      ...(fallbackFlow === undefined ? {} : { fallbackFlow }),
      ...(step.instructions === undefined
        ? {}
        : { instructions: step.instructions }),
      loginId: step.login_id,
      stepId: step.step_id,
      type: "display_and_wait" as const,
    },
  };
};

export interface RemoveNetworkDeps {
  changeSource?: typeof changeBridgeSource;
  forgetChecks?: typeof forgetBridgeChecks;
  forgetForm?: typeof forgetForm;
  forgetIntegration?: () => void;
  forgetSignIn?: typeof forgetSignIn;
  inTurn?: typeof inBridgeTurn;
  removeBridge?: typeof removeBridge;
  unlink?: typeof unlinkBridge;
}

export type RemoveNetworkResult = {
  label: string;
  logoutWarning?: string;
  network: Network["name"];
  removed: true;
};

/**
 * Removes a bridged messaging network: logs out (best effort), forgets its saved sign-in form and pending sign-in
 * notice, turns its source off, removes its bridge registration/files, and clears cached bridge state. Already-archived
 * messages and memory stay untouched. Shared by `bun life bridge remove` and `remove_messaging_network`.
 */
export async function removeMessagingNetwork(
  name: Network["name"],
  deps: RemoveNetworkDeps = {}
): Promise<RemoveNetworkResult> {
  const n = networkNamed(name);
  if (!deps.removeBridge) {
    // Before he is logged out of anything: its removal would be refused only after.
    hostPlatform.launchd.refuseJobChange();
  }
  let logoutWarning: string | undefined;
  await (deps.inTurn ?? inBridgeTurn)(async (): Promise<void> => {
    try {
      await (deps.unlink ?? unlinkBridge)(n.name);
    } catch (e: unknown) {
      logoutWarning = e instanceof Error ? e.message : String(e);
    }
    // What Life itself keeps of it goes first: a restart or a deletion that fails leaves no source on without its bridge.
    (deps.forgetForm ?? forgetForm)(n.name);
    (deps.changeSource ?? changeBridgeSource)(n, false);
    (deps.forgetSignIn ?? forgetSignIn)(n.name);
    await (deps.removeBridge ?? removeBridge)(n);
    (deps.forgetChecks ?? forgetBridgeChecks)();
    (deps.forgetIntegration ?? (() => forgetCached("integration mac")))();
  });
  return {
    label: n.label,
    ...(logoutWarning !== undefined ? { logoutWarning } : {}),
    network: n.name,
    removed: true,
  };
}

/** Phone/Mac-only wrapper for `remove_messaging_network`. */
export async function removeMessagingNetworkFromApp(
  a: PhoneNetworkRemove,
  by: { isOwnersApp: boolean },
  deps: RemoveNetworkDeps = {}
): Promise<RemoveNetworkResult> {
  if (!by.isOwnersApp) {
    throw new Refused("not_done", PHONE_REMOVE_REFUSAL);
  }
  refuseOutwardInCopy("removing a messaging network");
  return await removeMessagingNetwork(a.network, deps);
}
