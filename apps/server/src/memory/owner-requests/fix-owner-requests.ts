import {
  automationBuildNow,
  isAutomationStaleOf,
  readImessageAutomation,
} from "../../core/imessage-automation";
import type { PhonePushFailing } from "../../phone-push/voice-server-push";
import { readPhonePushFailing } from "../../phone-push/voice-server-push";
import { readAccessStatuses } from "../asks/access";
import type { RequestNeed } from "../asks/needs";
import { localDate } from "../time/zone-store";

// The fix asks (the v4 plan, bundle E): what is broken and needs him, written by code from a fixed list, never by a
// model: a network's bridge signed out or never linked, the month's amount about to be passed, and iMessage automation
// proven on another macOS build or tool version. A health read that fails is never a change: neither a new fix ask nor one gone; only what the bridge itself
// says, or what was spent.

/** The month's spending against his amount, as host reads it (`monthBudgetOf`). */
export interface MonthBudget {
  isPassed: boolean;
  monthly: number;
  projected: number;
  spent: number;
}

/** A network he must sign in, as host reads it (`readSignIns`): its bridge signed him out, or was added and never linked. */
export interface SignIn {
  label: string;
  name: string;
  /** The PIN to confirm in the network's app: a sign-in the watcher started with his remembered form (`signBackIn`). */
  pin?: string;
  state: "never-linked" | "signed-out";
}

/** Something that worked, stopped, and Life's own repair did not bring back (`broken-setup.ts`): the phone's line until it works. */
export interface BrokenSetup {
  line: string;
  ref: string;
  title: string;
}

/** What host checked and memory cannot: the month's spending, what is broken, and the networks he must sign in, read when the asks are. */
export interface HostChecks {
  budget?: MonthBudget;
  readBroken?: () => readonly BrokenSetup[];
  readSignIns: () => readonly SignIn[];
}

/**
 * One fix ask: its ref (stable while the cause lasts), its words, and which of the fix's options it offers.
 * Broken setup offers none: only its fix takes it away.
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

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** What follows a broken setup's own line: how it mends. */
const mendsOf = (ref: string) => {
  if (ref === "fix:broken/voice" || ref === "fix:broken/watcher") {
    return "Life starts it again when it opens there.";
  }
  return ref.startsWith("fix:broken/card/")
    ? "This goes away once it works again."
    : "Open Settings to fix it.";
};

/** A network's sign-in ask: signed out (with the `others` that are, since one notification stands for them all), or never linked since its bridge was added. */
const signInFixOf = (n: SignIn, signIns: readonly SignIn[]): Fix => {
  const others = signIns.filter((o) => o.state === "signed-out" && o !== n);
  if (n.state === "signed-out" && typeof n.pin === "string" && n.pin !== "") {
    return {
      context: `${n.label} signed Life out. Life is signing back in with the email and password you gave it; confirm with this PIN in ${n.label}.`,
      needs: [{ copy: true, kind: "text", label: "PIN", text: n.pin }],
      options: [],
      question: `Open ${n.label} on your phone and enter this PIN.`,
      ref: `fix:signed-out/${n.name}`,
      title: `${n.label} is signed out`,
    };
  }
  return n.state === "signed-out"
    ? {
        context: "Sign in again to receive new messages.",
        options: [],
        question: [
          "Its messages don’t reach Life.",
          ...(others.length > 0
            ? [
                `${LIST.format(others.map((o) => o.label))} ${others.length > 1 ? "are" : "is"} signed out too.`,
              ]
            : []),
        ].join(" "),
        ref: `fix:signed-out/${n.name}`,
        title: `${n.label} is signed out`,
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
 * The fix asks, the one list (pure): what is broken (`broken`, most serious first), his phone getting no pushes (`phonePush`), each network he must sign in, the month's amount when its pace
 * would pass it before the month ends and it is not passed yet (asked once: his answer is a Later to the next month),
 * and iMessage automation to check again on this build (`automationBuild`, given only when its proof is another's).
 */
export function fixesOf(
  signIns: readonly SignIn[],
  budget: MonthBudget | undefined,
  month: string,
  phonePush?: PhonePushFailing,
  automationBuild?: string,
  isAutomationAccessReady = false,
  broken: readonly BrokenSetup[] = []
): Fix[] {
  return [
    ...broken.map(({ line, ref, title }) => ({
      context: mendsOf(ref),
      options: [],
      question: line,
      ref,
      title,
    })),
    ...(typeof automationBuild === "string" && automationBuild !== ""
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
            options: [],
            question: "Open Life on your phone once.",
            ref: `fix:phone-push/${phonePush.since}`,
            title: "Notifications don't reach your phone",
          },
        ]
      : []),
    ...signIns.map((n) => signInFixOf(n, signIns)),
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

const isAutomationAccessReadyNow = () => {
  const { statuses } = readAccessStatuses();
  return statuses.accessibility === "done" && statuses.automation === "done";
};

/** The fix asks now (`fixesOf`), read only: whether the last push reached his phone, what host checked (`checks`: the month's spending, the networks he must sign in) and iMessage automation's proof. */
export const fixesNow = (checks: HostChecks | undefined, today: string) =>
  fixesOf(
    checks?.readSignIns() ?? [],
    checks?.budget,
    today.slice(0, 7),
    readPhonePushFailing(),
    staleAutomationBuild(),
    isAutomationAccessReadyNow(),
    checks?.readBroken?.()
  );

/** This Mac's build when iMessage automation was proven on another one (macOS or the tool changed); nothing re-tests on its own. */
function staleAutomationBuild() {
  const proof = readImessageAutomation();
  // Never proven: no build is read (`sw_vers`, macOS only).
  if (proof.provenFor === "") {
    return undefined;
  }
  const now = automationBuildNow();
  return isAutomationStaleOf(proof, now) ? now : undefined;
}
