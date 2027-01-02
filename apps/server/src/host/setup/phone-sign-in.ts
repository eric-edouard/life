import { randomUUID } from "node:crypto";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { callProviderSetup } from "../connector/provider-setup-call";
import { readGoogleAccountsShown } from "./google-accounts";
import type { GoogleSignIn } from "./google-phone-sign-in";
import { startGoogleSignIn } from "./google-phone-sign-in";
import type { SignInRedirect } from "./sign-in-redirect";
import { callbackOf, deliverRedirect, redirectOf } from "./sign-in-redirect";

// A sign-in he finishes on his phone (his "Yes, to all" of 23 Dec 2026, power 5): this computer starts it and names its
// page, his phone opens the page and catches where it ends, and this computer hands that to whatever waits for it. One
// sign-in is open at a time, it is used once, and it lapses. What can't be caught (a pasted code, a device code, a key)
// stays on the computer.

const OPEN_MS = 10 * MIN;
const STEP_MS = 1000;
/** How often an AI account's sign-in is read before Life gives up: for its page, then for its outcome. */
const PAGE_LOOKS = 25;
const END_LOOKS = 60;

const NO_LONGER_OPEN = "That sign-in is no longer open. Try again.";
const NOT_THIS_SIGN_IN = "That page doesn’t belong to this sign-in.";
const NOT_FINISHED = "Sign-in wasn’t finished. Try again.";

const Accounts = z.array(
  z.object({
    canSignIn: z.boolean(),
    instanceId: z.string(),
    label: z.string(),
  })
);
const Step = z.object({
  fields: z.array(z.unknown()).optional(),
  flowId: z.string().min(1).optional(),
  phase: z.string(),
  terminal: z.boolean().optional(),
  url: z.string().optional(),
  userCode: z.string().optional(),
});
type Step = z.infer<typeof Step>;

const ENDED = new Set(["cancelled", "failed", "idle", "succeeded"]);

/** What a sign-in needs from outside; a test passes its own made-up sign-in server. */
export interface PhoneSignInDeps {
  google: (address: string) => Promise<GoogleSignIn>;
  googleAccounts: () => Promise<
    readonly { address: string; needsSignIn: boolean }[]
  >;
  now: () => number;
  providers: typeof callProviderSetup;
  wait: (ms: number) => Promise<void>;
}

const DEPS: PhoneSignInDeps = {
  google: startGoogleSignIn,
  googleAccounts: async () => (await readGoogleAccountsShown()).accounts,
  now: () => clock().getTime(),
  providers: callProviderSetup,
  wait: (ms) => Bun.sleep(ms),
};

/** The sign-in now open: the page it was started for and how to finish or end it. */
interface Open {
  at: number;
  cancel: () => Promise<void>;
  finish: (callback: URL) => Promise<void>;
  id: string;
  /** Ends it when nothing else does: gog waits on its stdin whatever its `--timeout`. */
  lapse: ReturnType<typeof setTimeout>;
  redirect: SignInRedirect;
}

/** A sign-in just begun, its page still to be opened. */
type Started = Omit<Open, "at" | "id" | "lapse"> & { url: string };

export type SignInAsk =
  | { address: string; what: "google" }
  | { account: string; what: "agents" };

export type SignInStart = { flow: string; url: string } | { atComputer: true };

export function createPhoneSignIn(overrides: Partial<PhoneSignInDeps> = {}) {
  const deps = { ...DEPS, ...overrides };
  let open: Open | undefined;
  /** Starts run one after another: the server gives two at once the same flow, so one must end before the next. */
  let last: Promise<unknown> = Promise.resolve();

  const close = async () => {
    const was = open;
    open = undefined;
    clearTimeout(was?.lapse);
    await was?.cancel();
  };

  const askProviders = async (ask: object): Promise<unknown> => {
    const reply = await deps.providers(JSON.stringify(ask));
    if (reply.kind !== "done") {
      throw notDone(reply.why);
    }
    return reply.json;
  };

  const availableAccounts = async () => {
    const reply = await deps.providers(JSON.stringify({ op: "list" }));
    return reply.kind === "done"
      ? Accounts.parse(reply.json).filter((a) => a.canSignIn)
      : [];
  };

  const startAgents = async (account: string): Promise<Started | null> => {
    const first = Step.parse(
      await askProviders({ instanceId: account, op: "sign-in" })
    );
    // T3 may first answer "starting" with no id. Once known, never follow a replacement.
    let { flowId } = first;
    const readStep = async (): Promise<Step | null> => {
      const step = Step.parse(
        await askProviders({
          flowId,
          instanceId: account,
          op: "sign-in-state",
        })
      );
      flowId ??= step.flowId;
      return step.flowId === flowId ? step : null;
    };
    const follow = async (
      initial: Step | undefined,
      looks: number,
      isThere: (step: Step) => boolean
    ): Promise<Step | null> => {
      let step = initial;
      for (let look = 0; look < looks; look += 1) {
        if (step && isThere(step)) return step;
        await deps.wait(STEP_MS);
        const next = await readStep();
        if (next === null) return null;
        step = next;
      }
      return null;
    };
    const cancel = async () => {
      if (flowId !== undefined) {
        await deps.providers(
          JSON.stringify({
            flowId,
            instanceId: account,
            op: "cancel-sign-in",
          })
        );
      }
    };
    let step: Step | null;
    try {
      step = await follow(
        first,
        PAGE_LOOKS,
        (s) =>
          ENDED.has(s.phase) ||
          s.url !== undefined ||
          s.userCode !== undefined ||
          s.fields !== undefined ||
          s.terminal === true
      );
    } catch (error) {
      await cancel();
      throw error;
    }
    const url = step?.url;
    const redirect =
      url === undefined || step?.userCode !== undefined
        ? null
        : redirectOf(url);
    if (
      url === undefined ||
      redirect === null ||
      step?.flowId === undefined ||
      ENDED.has(step.phase)
    ) {
      await cancel();
      return null;
    }
    return {
      cancel,
      finish: async (callback) => {
        try {
          const current = await readStep();
          if (!current || ENDED.has(current.phase)) throw notDone(NOT_FINISHED);
          await deliverRedirect(callback);
        } catch {
          await cancel();
          throw notDone(NOT_FINISHED);
        }
        const end = await follow(undefined, END_LOOKS, (s) =>
          ENDED.has(s.phase)
        );
        if (end?.phase !== "succeeded") {
          await cancel();
          throw notDone(NOT_FINISHED);
        }
      },
      redirect,
      url,
    };
  };

  const startGoogle = async (address: string): Promise<Started | null> => {
    const google = await deps.google(address);
    const redirect = redirectOf(google.url);
    if (redirect === null) {
      await google.cancel();
      return null;
    }
    return {
      cancel: google.cancel,
      finish: (callback: URL) => google.finish(callback.href),
      redirect,
      url: google.url,
    };
  };

  const begin = async (ask: SignInAsk): Promise<SignInStart> => {
    // A stale offer cannot open a different account or cancel a newer sign-in.
    if (
      ask.what === "agents" &&
      !(await availableAccounts()).some((a) => a.instanceId === ask.account)
    ) {
      return { atComputer: true };
    }
    await close();
    const next =
      ask.what === "google"
        ? await startGoogle(ask.address)
        : await startAgents(ask.account);
    if (next === null) {
      return { atComputer: true };
    }
    const { url, ...flow } = next;
    const id = randomUUID();
    const lapse = setTimeout(() => {
      if (open?.id === id) {
        close().catch((error: unknown) => {
          log("run.error", { ...errorOf(error), step: "sign-in.lapse" });
        });
      }
    }, OPEN_MS);
    open = { ...flow, at: deps.now(), id, lapse };
    return { flow: id, url };
  };

  return {
    /** The AI accounts that need a sign-in, and a Google address known to need one. */
    async offer() {
      // An unread account list leaves the address to him and never blocks the AI choices.
      const [accounts, google] = await Promise.all([
        availableAccounts(),
        Promise.race([
          deps.googleAccounts().catch(() => []),
          deps.wait(STEP_MS).then(() => []),
        ]),
      ]);
      const address = google.find((a) => a.needsSignIn)?.address;
      return {
        accounts: accounts.map((a) => ({ id: a.instanceId, label: a.label })),
        ...(address === undefined ? {} : { googleAddress: address }),
      };
    },

    start(ask: SignInAsk): Promise<SignInStart> {
      const mine = last.then(() => begin(ask));
      last = mine.catch(() => null);
      return mine;
    },

    /** Where his phone caught the page's end. A wrong address leaves the sign-in open; the right one is used once. */
    async finish(flow: string, raw: string): Promise<void> {
      const was = open;
      if (was?.id !== flow || deps.now() - was.at > OPEN_MS) {
        throw notDone(NO_LONGER_OPEN);
      }
      const callback = callbackOf(was.redirect, raw);
      if (callback === null) {
        throw notDone(NOT_THIS_SIGN_IN);
      }
      open = undefined;
      clearTimeout(was.lapse);
      await was.finish(callback);
    },

    /** He closed the page, or his phone couldn't catch its end. */
    async cancel(flow: string): Promise<void> {
      if (open?.id === flow) {
        await close();
      }
    },
  };
}

export type PhoneSignIn = ReturnType<typeof createPhoneSignIn>;
