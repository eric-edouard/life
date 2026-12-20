import { statSync } from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import {
  automationBuildNow,
  isAutomationStaleOf,
  readImessageAutomation,
} from "../../core/imessage-automation";
import { writePrivate } from "../../core/secret";
import type { MatrixLogin as Login } from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import { NETWORKS } from "../../sources/shared/networks";

const { BRIDGES, isBridgeAdded, readLogins, readPin, signInOf } = matrixService;

import type { PhonePushFailing } from "../../sources/voice-server/voice-server-push";
import { readPhonePushFailing } from "../../sources/voice-server/voice-server-push";
import { readAccessStatuses } from "../asks/access";
import type { RequestNeed } from "../asks/needs";
import { localDate } from "../time/zone-store";

// The fix asks (the v4 plan, bundle E): what is broken and needs him, written by code from a fixed list, never by a
// model: a network's bridge signed out or never linked, the month's amount about to be passed, and iMessage automation
// proven on another macOS build or tool version. A health read that fails is never a change: neither a new fix ask nor one gone; only what the bridge itself
// says, or what was spent.

/** The bridges are asked at most this often: the watcher's minute comes every minute. */
const BRIDGES_EVERY = 5 * MIN;

/** The month's spending against his amount, as host reads it (`monthBudgetOf`). */
export interface MonthBudget {
  isPassed: boolean;
  monthly: number;
  projected: number;
  spent: number;
}

/** A network he must sign in: its bridge signed him out, or was added and never linked (`signInOf`). */
export interface SignIn {
  label: string;
  name: string;
  /** The PIN to confirm in the network's app: a sign-in the watcher started with his remembered form (`signBackIn`). */
  pin?: string;
  state: "never-linked" | "signed-out";
}

/**
 * One fix ask: its ref (stable while the cause lasts), its words, and which of the fix's options it offers.
 * Messaging sign-in fixes point to Life on his phone and clear automatically once the bridge reconnects.
 */
export interface Fix {
  /** For `fix:budget/*`: the current monthly cap (`budget.monthly`) that `raise` doubles. */
  budgetMonthly?: number;
  context: string;
  /** What he needs in hand to do it: a sign-in's PIN, with its copy button. */
  needs?: readonly RequestNeed[];
  options: readonly (
    | "keep"
    | "later"
    | "raise"
    | "run-check"
    | "show-on-computer"
  )[];
  question: string;
  ref: string;
  title: string;
}

const dollars = (n: number) => `$${n.toFixed(n < 10 ? 2 : 0)}`;

/** A network's sign-in ask: signed out, or never linked since its bridge was added. */
const signInFixOf = (n: SignIn): Fix => {
  if (n.state === "signed-out" && n.pin) {
    return {
      context: `${n.label} signed Life out. Life is signing back in with the email and password you gave it; confirm with this PIN in ${n.label}.`,
      needs: [{ copy: true, kind: "text", label: "PIN", text: n.pin }],
      options: ["later"],
      question: `Open ${n.label} on your phone and enter this PIN.`,
      ref: `fix:signed-out/${n.name}`,
      title: `Sign ${n.label} back in`,
    };
  }
  if (
    NETWORKS.some(
      (network) =>
        network.name === n.name &&
        "readByItsApp" in network &&
        network.readByItsApp
    )
  ) {
    const signedOut = n.state === "signed-out";
    const title = `${signedOut ? "Reconnect" : "Connect"} ${n.label} to send messages`;
    return {
      context: `Life keeps your saved ${n.label} history. Sign in to send messages from Life.`,
      options: ["later"],
      question: `${title}?`,
      ref: `fix:${signedOut ? "signed-out" : "not-linked"}/${n.name}`,
      title,
    };
  }
  return n.state === "signed-out"
    ? {
        context: `${n.label} signed Life out. Sign back in to receive new messages.`,
        options: ["later"],
        question: `Sign ${n.label} back in?`,
        ref: `fix:signed-out/${n.name}`,
        title: `Sign ${n.label} back in`,
      }
    : {
        context: `Life can read your ${n.label} messages and draft replies. You decide what to send.`,
        options: ["later"],
        question: `Connect ${n.label}?`,
        ref: `fix:not-linked/${n.name}`,
        title: `Connect ${n.label}`,
      };
};

/**
 * The fix asks, the one list (pure): his phone getting no pushes (`phonePush`), each network he must sign in, the month's amount when its pace
 * would pass it before the month ends and it is not passed yet (asked once: his answer is a Later to the next month),
 * and iMessage automation to check again on this build (`automationBuild`, given only when its proof is another's).
 */
export function fixesOf(
  signIns: readonly SignIn[],
  budget: MonthBudget | undefined,
  month: string,
  phonePush?: PhonePushFailing,
  automationBuild?: string,
  isAutomationAccessReady = false
): Fix[] {
  return [
    ...(automationBuild
      ? [
          {
            // What he loses and what one tap does, no system named; the question is the title, so the card shows it once.
            context:
              "A macOS update stopped Life from reacting, replying and editing in Messages. Texts and files still go.\n\nThe check sends you one message to yourself, then unsends it.",
            options: [
              isAutomationAccessReady ? "run-check" : "show-on-computer",
              "later",
            ] as const,
            question: "Let Life react and reply in Messages again?",
            ref: `fix:messages-automation/${automationBuild}`,
            title: "Let Life react and reply in Messages again?",
          },
        ]
      : []),
    ...(phonePush
      ? [
          {
            context: `Since ${localDate(phonePush.since)}, none of Life's notifications reached your phone (${phonePush.reason}), so new cards came silently. Opening Life on your phone gives it a fresh address; this goes once one reaches it.`,
            options: ["later"] as const,
            question: "Open Life on your phone once.",
            ref: `fix:phone-push/${phonePush.since}`,
            title: "Notifications don't reach your phone",
          },
        ]
      : []),
    ...signIns.map(signInFixOf),
    ...(budget && !budget.isPassed && budget.projected > budget.monthly
      ? [
          {
            budgetMonthly: budget.monthly,
            context: `${dollars(budget.spent)} spent so far this month; at this pace Life passes your ${dollars(budget.monthly)} before the month ends. Past it, Life slows its background work; recording and answering never stop.`,
            options: ["raise", "keep"] as const,
            question: `Raise this month's amount to ${dollars(budget.monthly * 2)}?`,
            ref: `fix:budget/${month}`,
            title: "Life's spending this month",
          },
        ]
      : []),
  ];
}

/** The networks he must sign in, as the watcher last read them (`recordSignIns`): a restart keeps them. */
const SIGN_INS = join(BRIDGES, "sign-ins.json");
const readStoredSignIns = () => readJson<SignIn[]>(SIGN_INS) ?? [];
const writeSignIns = (signIns: readonly SignIn[]) =>
  writePrivate(SIGN_INS, JSON.stringify(signIns));

/** He just linked or removed network `name` (`afterLinked`, its removal): its card leaves at once, before the next read. */
export const forgetSignIn = (name: string) =>
  writeSignIns(readStoredSignIns().filter((s) => s.name !== name));

/**
 * The networks he must sign in after one read of each added bridge (`logins`, undefined when it could not be read):
 * a failed read keeps that network's last good sign-in (`last`), never a change (Nod's last verified read). Pure.
 */
export const signInsOf = (
  last: readonly SignIn[],
  reads: readonly { label: string; logins?: Login[]; name: string }[]
): SignIn[] =>
  reads.flatMap(({ label, logins, name }) => {
    if (!logins) {
      return last.filter((s) => s.name === name);
    }
    const state = signInOf(logins);
    return state ? [{ label, name, state }] : [];
  });

let readAt = 0;

/**
 * The watcher's minute, its one caller: each added bridge read at most every 5 minutes, and the networks he must sign in
 * stored (`signInsOf` over the stored ones), so a failed read, even the first after a restart, hides no card.
 */
export async function recordSignIns() {
  const now = clock().getTime();
  if (now - readAt < BRIDGES_EVERY) {
    return;
  }
  readAt = now;
  const before = statSync(SIGN_INS, { throwIfNoEntry: false })?.mtimeMs;
  const reads = await Promise.all(
    NETWORKS.filter((n) => isBridgeAdded(n.name)).map(async (n) => ({
      label: n.label,
      logins: await readLogins(n.name).catch(() => undefined),
      name: n.name,
    }))
  );
  // He linked or removed one meanwhile (`forgetSignIn`): these reads may predate it; the next ones won't.
  if (statSync(SIGN_INS, { throwIfNoEntry: false })?.mtimeMs !== before) {
    readAt = 0;
    return;
  }
  writeSignIns(signInsOf(readStoredSignIns(), reads));
}

const isAutomationAccessReadyNow = () => {
  const { statuses } = readAccessStatuses();
  return statuses.accessibility === "done" && statuses.automation === "done";
};

/** The fix asks now (`fixesOf`), read only: whether the last push reached his phone, the sign-ins the watcher stored, the month's spending host read (`budget`), the PIN of a sign-in it started (`readPin`) and iMessage automation's proof. */
export const fixesNow = (budget: MonthBudget | undefined, today: string) =>
  fixesOf(
    withPins(readStoredSignIns()),
    budget,
    today.slice(0, 7),
    readPhonePushFailing(),
    staleAutomationBuild(),
    isAutomationAccessReadyNow()
  );

/** This Mac's build when iMessage automation was proven on another one (macOS or the tool changed); nothing re-tests on its own. */
function staleAutomationBuild() {
  const proof = readImessageAutomation();
  // Never proven: no build is read (`sw_vers`, macOS only).
  if (proof.provenFor === "") {
    return;
  }
  const now = automationBuildNow();
  return isAutomationStaleOf(proof, now) ? now : undefined;
}

/**
 * Each signed-out network with the PIN the watcher got for it, read now: a PIN lasts 2 minutes, less than the bridges'
 * read here (`BRIDGES_EVERY`), so a network with one is signed out even before that read sees it.
 */
export function withPins(signIns: readonly SignIn[]): SignIn[] {
  const pinned = NETWORKS.filter(
    (n) => readPin(n.name) && !signIns.some((s) => s.name === n.name)
  ).map((n): SignIn => ({ label: n.label, name: n.name, state: "signed-out" }));
  return [...signIns, ...pinned].map((s) =>
    s.state === "signed-out" ? { ...s, pin: readPin(s.name) } : s
  );
}
