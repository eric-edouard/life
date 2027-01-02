import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { log } from "../../core/log";
import { TEST } from "../../core/paths";
import type { StoreShape } from "../../core/sqlite";
import { thrownErrorOf } from "../../core/thrown-error";
import { NETWORKS } from "../shared/networks";
import {
  BRIDGES,
  configOf,
  matrixCall,
  OWNER,
  withBridgeDb,
} from "./matrix-homeserver";
import type { PastedRequest } from "./matrix-pasted-request";

// His logins on each bridge, through the bridge's own provisioning API: whether it is added, linked and connected,
// and each step of a sign-in.

/** Whether a network's bridge is added: its folder holds its config (`bun life bridge add`). */
export const isBridgeAdded = (network: string) =>
  existsSync(join(BRIDGES, network, "config.yaml"));

/** The bridge's own table of his logins. */
export const BRIDGE_LOGIN_SHAPE: StoreShape = { user_login: ["id"] };

/** His logins on a bridge, as its own database holds them (the network's ids); none when the bridge isn't on this Mac. */
export const loginIdsOf = (bridge: string, bridges = BRIDGES) =>
  withBridgeDb(
    bridge,
    (db) =>
      db
        .query<{ id: string }, []>("select id from user_login")
        .all()
        .map((l) => l.id),
    BRIDGE_LOGIN_SHAPE,
    bridges
  ) ?? [];

/** Whether he has linked a network's bridge: it holds a login. */
export const isBridgeLinked = (network: string) =>
  loginIdsOf(network).length > 0;

/** The bridge's own provisioning secret and address, read from its config: never copied. */
function provisioning(bridge: string) {
  const { appservice, provisioning: p } = configOf(bridge);
  if (
    p?.shared_secret === undefined ||
    p.shared_secret === "" ||
    appservice?.port === undefined ||
    appservice.port === 0
  ) {
    throw new Error(`${bridge}: no provisioning secret or port in its config`);
  }
  return { port: appservice.port, secret: p.shared_secret };
}

/** A call to the bridge's provisioning API, as him. */
export function provision(
  bridge: string,
  path: string,
  init: RequestInit = {}
) {
  const { port, secret } = provisioning(bridge);
  return matrixCall(
    `http://127.0.0.1:${port}/_matrix/provision/v3/${path}?user_id=${encodeURIComponent(OWNER)}`,
    secret,
    init
  );
}

// The bridge states it comes back from by itself: not a block.
const PASSING = new Set([
  "CONNECTED",
  "CONNECTING",
  "BACKFILLING",
  "TRANSIENT_DISCONNECT",
]);

/** One of his logins on a bridge, with the state it last reported (none yet just after a start). */
export interface Login {
  state?: { message?: string; state_event?: string };
}

/** Why a bridge with these logins isn't working: never linked, or a login in a state it won't leave by itself. */
export function bridgeBlockOf(bridge: string, logins: Login[]) {
  if (logins.length === 0) {
    return `${bridge} bridge not linked`;
  }
  const down = logins.find((l) => !PASSING.has(l.state?.state_event ?? ""));
  return down
    ? `${bridge} bridge ${down.state?.state_event ?? "unknown"}${down.state?.message !== undefined && down.state.message !== "" ? `: ${down.state.message}` : ""}`
    : undefined;
}

/** A login state the bridge won't leave by itself: he must sign in again. */
const SIGNED_OUT = new Set(["BAD_CREDENTIALS", "LOGGED_OUT"]);

/** Whether he must sign the bridge in (the fix asks', the Mac's sign-in): a login signed out, or none ever; else none. */
export function signInOf(
  logins: Login[]
): "never-linked" | "signed-out" | undefined {
  if (logins.length === 0) {
    return "never-linked";
  }
  return logins.some((l) => SIGNED_OUT.has(l.state?.state_event ?? ""))
    ? "signed-out"
    : undefined;
}

/** A login state that says he is in. */
const SIGNED_IN = new Set(["BACKFILLING", "CONNECTED"]);

/** Whether the bridge says every login is in: only that proves a signed-out one is back, never one still connecting. */
export const areSignedIn = (logins: Login[]) =>
  logins.every((l) => SIGNED_IN.has(l.state?.state_event ?? ""));

const loginSchema: z.ZodType<Login> = z.looseObject({
  state: z
    .looseObject({
      message: z.string().optional(),
      state_event: z.string().optional(),
    })
    .optional(),
});
const loginIdSchema = z.looseObject({ id: z.string() });
const loginStepSchema: z.ZodType<LoginStep> = z.looseObject({
  complete: z.looseObject({ user_login_id: z.string().optional() }).optional(),
  cookies: z
    .looseObject({
      extract_js: z.string().optional(),
      fields: z
        .array(
          z.looseObject({
            id: z.string(),
            required: z.boolean().optional(),
            sources: z
              .array(
                z.looseObject({
                  cookie_domain: z.string().optional(),
                  name: z.string(),
                  request_url_regex: z.string().optional(),
                  type: z.string(),
                })
              )
              .optional(),
          })
        )
        .optional(),
      url: z.string().optional(),
      user_agent: z.string().optional(),
      wait_for_url_pattern: z.string().optional(),
    })
    .optional(),
  display_and_wait: z
    .looseObject({ data: z.string().optional(), type: z.string().optional() })
    .optional(),
  instructions: z.string().optional(),
  login_id: z.string(),
  step_id: z.string(),
  type: z.enum(["complete", "cookies", "display_and_wait", "user_input"]),
  user_input: z
    .looseObject({
      fields: z
        .array(
          z.looseObject({
            description: z.string().optional(),
            id: z.string(),
            name: z.string().optional(),
            type: z.string().optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

/** Whether each login has reported a state: just after a start one has none yet, which `blockOf` would read as down. */
export const hasStates = (logins: Login[]) =>
  logins.every(
    (l) => l.state?.state_event !== undefined && l.state.state_event !== ""
  );

/** His logins, as the bridge itself says; throws when it isn't answering or answers with no list (never "never linked"). 3 s: the status snapshot waits for it; 30 s for a test's fake bridge, as a loaded Mac's check is no outage. */
export async function readLogins(bridge: string, callerSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(TEST ? 30_000 : 3000);
  const signal = callerSignal
    ? AbortSignal.any([timeout, callerSignal])
    : timeout;
  const { logins } = await provision(bridge, "whoami", { signal });
  if (!Array.isArray(logins)) {
    throw new TypeError(`${bridge}: whoami answered 200 with no logins list`);
  }
  return z.array(loginSchema).parse(logins);
}
/** Why the bridge isn't working now, as it says itself: not running, never linked, a login not connected; else none. */
export async function readBlock(bridge: string) {
  try {
    return bridgeBlockOf(bridge, await readLogins(bridge));
  } catch (error) {
    log("run.error", {
      bridge,
      error: thrownErrorOf(error).message,
      step: "bridge.reach",
    });
    // He reads it on the card his Send left: its cause is the log's.
    const label = NETWORKS.find((n) => n.name === bridge)?.label ?? bridge;
    return `${label} isn't connected right now`;
  }
}

/** One step of a bridge's login, as its provisioning API gives it (mautrix's bridgev2 `LoginStep`). */
export interface LoginStep {
  complete?: { user_login_id?: string };
  cookies?: {
    /** A script the sign-in page runs: it resolves to some of the fields' values (a `special` source names one). */
    extract_js?: string;
    fields?: {
      id: string;
      required?: boolean;
      sources?: {
        cookie_domain?: string;
        name: string;
        request_url_regex?: string;
        type: string;
      }[];
    }[];
    url?: string;
    /** The browser the bridge's own requests claim to be: cookies signed in as another one are revoked as stolen. */
    user_agent?: string;
    /** The page to have reached before the window closes (past 2FA). */
    wait_for_url_pattern?: string;
  };
  display_and_wait?: { data?: string; type?: string };
  instructions?: string;
  login_id: string;
  step_id: string;
  type: "complete" | "cookies" | "display_and_wait" | "user_input";
  user_input?: {
    fields?: {
      description?: string;
      id: string;
      name?: string;
      type?: string;
    }[];
  };
}

export type CookieStep = NonNullable<LoginStep["cookies"]>;

/** Each cookie field's value from what he pasted: by its sources (a cookie, a request header). */
export function cookieValues(
  fields: NonNullable<CookieStep["fields"]>,
  pasted: PastedRequest
) {
  return new Map(
    fields.flatMap((f) => {
      const value = [...(f.sources ?? []), { name: f.id, type: "cookie" }]
        .map((s) =>
          s.type === "request_header"
            ? pasted.headers.get(s.name.toLowerCase())
            : pasted.cookies.get(s.name)
        )
        .find(Boolean);
      return value !== undefined && value !== ""
        ? [[f.id, value] as const]
        : [];
    })
  );
}

/** A login step's call to the bridge may wait minutes: a display-and-wait step blocks until he did it in the other app. */
const loginCall = (body: unknown, callerSignal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(10 * MIN);
  return {
    body: JSON.stringify(body),
    method: "POST",
    signal: callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout,
  };
};

/** Starts a login on the bridge by `flow` (its network's `loginFlow`): its first step. */
export const startLogin = async (
  bridge: string,
  flow: string,
  signal?: AbortSignal
): Promise<LoginStep> =>
  loginStepSchema.parse(
    await provision(
      bridge,
      `login/start/${encodeURIComponent(flow)}`,
      loginCall({}, signal)
    )
  );

/**
 * Sends one step's answers (its fields' or cookies' values by id; none for a display-and-wait step, which returns once
 * he did what it shows); the bridge's next step, or `complete`. Throws what the bridge refused.
 */
export const submitLoginStep = async (
  bridge: string,
  step: Pick<LoginStep, "login_id" | "step_id" | "type">,
  answers: Record<string, string>,
  signal?: AbortSignal
): Promise<LoginStep> =>
  loginStepSchema.parse(
    await provision(
      bridge,
      `login/step/${[step.login_id, step.step_id, step.type].map(encodeURIComponent).join("/")}`,
      loginCall(answers, signal)
    )
  );

/** Logs every login of his on the bridge out. */
export async function unlinkBridge(bridge: string) {
  const who = await provision(bridge, "whoami");
  const logins = z.array(loginIdSchema).parse(who.logins ?? []);
  for (const l of logins) {
    await provision(bridge, `logout/${encodeURIComponent(l.id)}`, {
      method: "POST",
    });
  }
}
