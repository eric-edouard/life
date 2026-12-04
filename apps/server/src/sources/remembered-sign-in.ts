import { readFileSync } from "node:fs";
import { clock, HOUR } from "../core/clock";
import { SECRETS, writeSecret } from "../core/secret";
import { REFUSED, startLogin, submitLoginStep } from "./matrix";
import { NETWORKS, type Network } from "./networks";

// A network that remembers its sign-in form (`remembersForm`, LINE's email and password): Life keeps his answers to it
// in a secret file and, once the bridge signs him out, starts the sign-in again itself; he only confirms the PIN the
// network shows (the fix ask carries it, `memory/fix-checks.ts`). Nothing but the bridge on loopback sees the form.

type Forms = Record<string, Record<string, string>>;

const readForms = (): Forms => {
  try {
    return JSON.parse(readFileSync(SECRETS.networkForms, "utf8")) as Forms;
  } catch {
    return {};
  }
};

const writeForms = (forms: Forms) =>
  writeSecret("networkForms", JSON.stringify(forms));

/** Keeps his answers to a network's login step when it is the form that network remembers; any other step, nothing. */
export function rememberForm(
  n: Network,
  stepId: string,
  answers: Record<string, string>
) {
  if (n.remembersForm === stepId) {
    writeForms({ ...readForms(), [n.name]: answers });
  }
}

/** A PIN as the bridge's instructions end with it ("…enter this PIN on your mobile device: 123456"). */
const PIN = /(\d{4,8})\s*$/;

/** Between two sign-ins Life starts itself, while he hasn't confirmed: the network shows each on his phone. */
// ponytail: a fixed 3 hours, a backoff if an unanswered PIN every 3 hours proves too many.
const RETRY_EVERY = 3 * HOUR;

/** The sign-in Life started itself, by network: its PIN while the bridge waits for him. */
const started = new Map<string, { pin?: string; retryAt: number }>();

/**
 * The PIN he enters in the network's app to sign Life back in: the one waiting, else a sign-in started now with his
 * remembered form (at most every `RETRY_EVERY`). None without a form, or while none waits. `onLinked` runs once he
 * confirmed. A form the network refuses is forgotten: his next sign-in on the Mac keeps the new one.
 */
export async function pinToSignBackIn(name: string, onLinked: () => void) {
  const n = NETWORKS.find((x) => x.name === name) as Network | undefined;
  const form = n?.remembersForm ? readForms()[name] : undefined;
  const now = clock().getTime();
  const last = started.get(name);
  if (!(n && form) || last?.pin || (last && now < last.retryAt)) {
    return last?.pin;
  }
  const entry: { pin?: string; retryAt: number } = {
    retryAt: now + RETRY_EVERY,
  };
  started.set(name, entry);
  try {
    const first = await startLogin(name, n.loginFlow);
    if (first.step_id !== n.remembersForm) {
      return;
    }
    const wait = await submitLoginStep(name, first, form);
    const pin = PIN.exec(wait.instructions ?? "")?.[1];
    if (wait.type !== "display_and_wait" || !pin) {
      return;
    }
    entry.pin = pin;
    submitLoginStep(name, wait, {})
      .then(() => {
        started.delete(name);
        onLinked();
      })
      .catch(() => undefined)
      .finally(() => {
        entry.pin = undefined;
      });
    return pin;
  } catch (e) {
    if (REFUSED.test((e as Error).message)) {
      const { [name]: _, ...rest } = readForms();
      writeForms(rest);
    }
  }
}

/** Forgets what Life started (tests). */
export const forgetStartedSignIns = () => started.clear();
