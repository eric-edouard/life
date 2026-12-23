import { randomUUID } from "node:crypto";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readGoogleAccounts } from "../../core/gog";
import { notDone } from "../../core/refused";
import { readOwner } from "../../memory/identity/read-truth";
import { callProviderSetup } from "../connector/provider-setup-call";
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
  flowId: z.string().optional(),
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
  googleAccounts: () => Promise<readonly { address: string; valid: boolean }[]>;
  now: () => number;
  ownerEmail: () => string | undefined;
  providers: typeof callProviderSetup;
  wait: (ms: number) => Promise<void>;
}

const DEPS: PhoneSignInDeps = {
  google: startGoogleSignIn,
  googleAccounts: readGoogleAccounts,
  now: () => clock().getTime(),
  ownerEmail: () => readOwner()?.email,
  providers: callProviderSetup,
  wait: (ms) => Bun.sleep(ms),
};

/** The sign-in now open: the page it was started for and how to finish or end it. */
interface Open {
  at: number;
  cancel: () => Promise<void>;
  finish: (callback: URL) => Promise<void>;
  id: string;
  redirect: SignInRedirect;
}

/** A sign-in just begun, its page still to be opened. */
type Started = Omit<Open, "at" | "id"> & { url: string };

export type SignInAsk =
  | { address: string; what: "google" }
  | { account: string; what: "agents" };

export type SignInStart = { flow: string; url: string } | { atComputer: true };

export function createPhoneSignIn(overrides: Partial<PhoneSignInDeps> = {}) {
  const deps = { ...DEPS, ...overrides };
  let open: Open | undefined;
  /** Counts starts: a slow one that another overtook never becomes the open sign-in. */
  let started = 0;

  const close = async () => {
    const was = open;
    open = undefined;
    await was?.cancel();
  };

  const askProviders = async (ask: object): Promise<unknown> => {
    const reply = await deps.providers(JSON.stringify(ask));
    if (reply.kind !== "done") {
      throw notDone(reply.why);
    }
    return reply.json;
  };

  /** The account's sign-in, read every second until `isThere`; null when it never is. */
  const follow = async (
    account: string,
    first: Step | undefined,
    looks: number,
    isThere: (step: Step) => boolean
  ): Promise<Step | null> => {
    let step = first;
    for (let look = 0; look < looks; look += 1) {
      if (step && isThere(step)) {
        return step;
      }
      await deps.wait(STEP_MS);
      step = Step.parse(
        await askProviders({ instanceId: account, op: "sign-in-state" })
      );
    }
    return null;
  };

  const startAgents = async (account: string): Promise<Started | null> => {
    const step = await follow(
      account,
      Step.parse(await askProviders({ instanceId: account, op: "sign-in" })),
      PAGE_LOOKS,
      (s) =>
        ENDED.has(s.phase) ||
        s.url !== undefined ||
        s.userCode !== undefined ||
        s.fields !== undefined ||
        s.terminal === true
    );
    const cancel = async () => {
      if (step?.flowId !== undefined) {
        await deps.providers(
          JSON.stringify({
            flowId: step.flowId,
            instanceId: account,
            op: "cancel-sign-in",
          })
        );
      }
    };
    const url = step?.url;
    const redirect =
      url === undefined || step?.userCode !== undefined
        ? null
        : redirectOf(url);
    if (url === undefined || redirect === null) {
      await cancel();
      return null;
    }
    return {
      cancel,
      finish: async (callback) => {
        try {
          await deliverRedirect(callback);
        } catch {
          await cancel();
          throw notDone(NOT_FINISHED);
        }
        const end = await follow(account, undefined, END_LOOKS, (s) =>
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

  return {
    /** The AI accounts that need a sign-in, and the Google address this computer already knows. */
    async offer() {
      const google = await deps.googleAccounts();
      const address =
        google.find((a) => !a.valid)?.address ?? deps.ownerEmail();
      const reply = await deps.providers(JSON.stringify({ op: "list" }));
      // Agents off or their server away: Google's sign-in still stands.
      const rows =
        reply.kind === "done" ? Accounts.parse(reply.json) : undefined;
      return {
        accounts: (rows ?? [])
          .filter((a) => a.canSignIn)
          .map((a) => ({ id: a.instanceId, label: a.label })),
        ...(address === undefined ? {} : { googleAddress: address }),
      };
    },

    async start(ask: SignInAsk): Promise<SignInStart> {
      started += 1;
      const mine = started;
      await close();
      const next =
        ask.what === "google"
          ? await startGoogle(ask.address)
          : await startAgents(ask.account);
      if (next === null) {
        return { atComputer: true };
      }
      const { url, ...flow } = next;
      if (mine !== started) {
        await flow.cancel();
        throw notDone(NO_LONGER_OPEN);
      }
      open = { ...flow, at: deps.now(), id: randomUUID() };
      return { flow: open.id, url };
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
