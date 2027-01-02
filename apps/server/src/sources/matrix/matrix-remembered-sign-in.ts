import { join } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SECRETS, writePrivate, writeSecret } from "../../core/secret";
import type { Network } from "../shared/networks";
import { NETWORKS } from "../shared/networks";
import { BRIDGES } from "./matrix-homeserver";
import type { LoginStep } from "./matrix-login";
import {
  readLogins,
  signInOf,
  startLogin,
  submitLoginStep,
} from "./matrix-login";

// A network that remembers its sign-in form (`remembersForm`, LINE's email and password): Life keeps his answers to it
// in a secret file and, once the bridge signs him out, the watcher alone starts the sign-in again (`signBackIn`); he
// only confirms the PIN the network shows, which every process reads from one file (`readPin`) for the fix ask
// (`memory/owner-requests/fix-owner-requests.ts`). Nothing but the bridge on loopback sees the form.

type Forms = Record<string, Record<string, string>>;

const readForms = () => readJson<Forms>(SECRETS.networkForms) ?? {};
const writeForms = (forms: Forms) =>
  writeSecret("networkForms", JSON.stringify(forms));

/** The sign-in the watcher started, by network: its PIN until it expires, and when it may start another. */
type Started = Record<
  string,
  { pin?: string; pinUntil?: number; retryAt: number }
>;
const STARTED = join(BRIDGES, "sign-back-in.json");
const readStarted = () => readJson<Started>(STARTED) ?? {};
function setStarted(name: string, entry?: Started[string]) {
  const { [name]: _, ...rest } = readStarted();
  writePrivate(
    STARTED,
    JSON.stringify(entry ? { ...rest, [name]: entry } : rest)
  );
}

/** Forgets a network's form, and the sign-in started with it: refused by the network, or its bridge removed. */
export function forgetForm(name: string) {
  const { [name]: _, ...rest } = readForms();
  writeForms(rest);
  setStarted(name);
}

/**
 * Keeps his answers to a network's login step, once the bridge took them (its next step is another), when it is the form
 * that network remembers. The watcher starts none while that sign-in may still wait for his PIN (the bridge's 10 minutes).
 */
export function rememberForm(
  n: Network,
  step: string,
  answers: Record<string, string>,
  next: Pick<LoginStep, "step_id">
) {
  if (n.remembersForm === step && next.step_id !== step) {
    writeForms({ ...readForms(), [n.name]: answers });
    setStarted(n.name, { retryAt: clock().getTime() + 10 * MIN });
  }
}

/** The PIN he enters in the network's app to confirm the sign-in Life started itself, while it waits: read only. */
export const readPin = (name: string) => {
  const s = readStarted()[name];
  return s?.pin !== undefined &&
    s.pin !== "" &&
    clock().getTime() < (s.pinUntil ?? 0)
    ? s.pin
    : undefined;
};

/** A PIN as the bridge's instructions end with it ("…enter this PIN on your mobile device: 123456"). */
const PIN = /(\d{4,8})\s*$/;

/** Extracts a trailing numeric PIN from bridge instructions when present. */
export const pinFromInstructions = (
  instructions?: string
): string | undefined => PIN.exec(instructions ?? "")?.[1];
/** The LINE bridge polls for his confirmation about 2 minutes (its 120 s poll); the PIN leaves the card when it ends. */
const PIN_LASTS = 3 * MIN;
/** Between two sign-ins Life starts while he hasn't confirmed: the network shows each on his phone. */
// ponytail: a fixed 3 hours, a backoff if an unanswered PIN every 3 hours proves too many.
const RETRY_EVERY = 3 * HOUR;
/** After a failed call (offline just after a wake, a bridge not answering): no PIN was shown, so try again soon. */
const FAILED_CALL_RETRY = 10 * MIN;

let isStarting = false;

/**
 * Submits a network's remembered form on loopback when `first` is `n.remembersForm` and a form is saved; forgets the
 * form if the network refuses it (same rule as `signBackIn`). Keeps secrets inside this module: callers never see them.
 */
export const submitRememberedForm = async (
  n: Network,
  first: LoginStep
): Promise<
  | { outcome: "none" | "refused" | "transient" }
  | { outcome: "step"; step: LoginStep }
> => {
  const form = n.remembersForm === undefined ? undefined : readForms()[n.name];
  if (form === undefined || first.step_id !== n.remembersForm) {
    return { outcome: "none" };
  }
  const now = clock().getTime();
  setStarted(n.name, { retryAt: now + 10 * MIN });
  const next = await submitLoginStep(n.name, first, form);
  if (next.step_id === n.remembersForm) {
    if (
      (next.instructions ?? "").startsWith(
        "Error when logging in: Login failed:"
      )
    ) {
      setStarted(n.name, { retryAt: now + FAILED_CALL_RETRY });
      return { outcome: "transient" };
    }
    forgetForm(n.name);
    return { outcome: "refused" };
  }
  return { outcome: "step", step: next };
};

/**
 * The watcher's minute, its one caller: each network with a remembered form whose bridge signed him out gets a sign-in
 * started with that form (at most every `RETRY_EVERY`), its PIN written for `readPin`. `onLinked` runs once he confirmed.
 * Never for a network that is not `isWanted` (its source is off): he would get a PIN for an app he stopped using.
 * A form the network refuses is forgotten: his next sign-in keeps the new one.
 */
export async function signBackIn(
  onLinked: (n: Network) => void,
  isWanted: (n: Network) => boolean = () => true
) {
  if (isStarting) {
    return;
  }
  isStarting = true;
  try {
    const forms = readForms();
    const now = clock().getTime();
    for (const n of NETWORKS as readonly Network[]) {
      const form =
        n.remembersForm !== undefined && n.remembersForm !== "" && isWanted(n)
          ? forms[n.name]
          : undefined;
      const last = readStarted()[n.name];
      if (form && !(last && now < last.retryAt)) {
        await startWith(n, form, now, onLinked);
      }
    }
  } finally {
    isStarting = false;
  }
}

async function startWith(
  n: Network,
  form: Record<string, string>,
  now: number,
  onLinked: (n: Network) => void
) {
  try {
    if (signInOf(await readLogins(n.name)) !== "signed-out") {
      return;
    }
    setStarted(n.name, { retryAt: now + RETRY_EVERY });
    const first = await startLogin(n.name, n.loginFlow);
    if (first.step_id !== n.remembersForm) {
      return;
    }
    const wait = await submitLoginStep(n.name, first, form);
    // The LINE bridge answers a refused password with its form again (an error step), not a 4xx; a failed call too.
    if (wait.step_id === n.remembersForm) {
      if (
        (wait.instructions ?? "").startsWith(
          "Error when logging in: Login failed:"
        )
      ) {
        setStarted(n.name, { retryAt: now + FAILED_CALL_RETRY });
      } else {
        forgetForm(n.name);
      }
      return;
    }
    const pin = PIN.exec(wait.instructions ?? "")?.[1];
    if (wait.type !== "display_and_wait" || pin === undefined || pin === "") {
      return;
    }
    setStarted(n.name, {
      pin,
      pinUntil: now + PIN_LASTS,
      retryAt: now + RETRY_EVERY,
    });
    // Its wait ends linked, or not: then the dead PIN leaves the card, and the next try waits its turn.
    submitLoginStep(n.name, wait, {})
      .then(
        (s) => s.type === "complete",
        () => false
      )
      .then((isLinked) => {
        if (isLinked) {
          setStarted(n.name);
          onLinked(n);
        } else if (readStarted()[n.name]?.pin === pin) {
          setStarted(n.name, { retryAt: now + RETRY_EVERY });
        }
      })
      .catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "watch.sign-back-in" })
      );
  } catch {
    // The bridge not answering, or refusing a call (a 4xx): no word on his password, which stays for a try soon.
    setStarted(n.name, { retryAt: now + FAILED_CALL_RETRY });
  }
}
