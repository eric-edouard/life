import type { GogRunner, GoogleAccount } from "../../core/gog";
import {
  gogJson,
  readAccountsShortOfGrant,
  readGoogleAccounts,
  readGoogleAccountsAfresh,
  readGoogleConsentRevision,
  recordGoogleConsentRevision,
  wasLastAccountsReadFailed,
} from "../../core/gog";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { changeSetting } from "../settings/settings-gate";

// The Google accounts page of his apps: each account Life holds, what Life really does with it, and its removal. Life
// reads mail and contacts from every account, but a calendar and tasks only from the one each was set on, so the words
// are made here from his settings, once for the three apps.

const UNREAD = "Life couldn’t check your Google accounts. Try again.";

/** The source whose switch covers Google's mail and contacts. */
const GOOGLE_SOURCE = SOURCES.find((s) => s.googleAccount)?.name;

/** One account as his apps show it. */
interface GoogleAccountShown {
  /** The account's page: what Life does with it. */
  about: string;
  address: string;
  /** Under its address. */
  line: string;
  /** Only a new sign-in mends it. */
  needsSignIn: boolean;
  /** What its removal changes, said before he confirms. */
  removal: string;
}

interface GoogleAccountsShown {
  accounts: GoogleAccountShown[];
  /** Under the page's own row in Data sources. */
  summary: string;
}

const listed = (words: readonly string[]) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(words);

/** What his settings do with `address`. */
function usesOf(address: string, now: Settings) {
  const isIt = (account: string | undefined) =>
    account?.toLowerCase() === address.toLowerCase();
  const isRead =
    GOOGLE_SOURCE !== undefined && now.sources.includes(GOOGLE_SOURCE);
  return {
    appointments: isIt(now.appointmentsCalendar?.account),
    isRead,
    pastDays: isIt(now.pastCalendar?.account),
    report: isIt(now.nightlyReportAccount),
    tasks: now.todoList?.backend === "google" && isIt(now.todoList.account),
  };
}

const SENDS = "send mail from it when you approve";

/** Under its address, and on its own page. */
function standingOf(
  { isUnchecked, valid }: GoogleAccount,
  isShort: boolean,
  reads: readonly string[]
): Pick<GoogleAccountShown, "about" | "line" | "needsSignIn"> {
  if (!valid && isUnchecked !== true) {
    return {
      about:
        "Google signed Life out. Sign in again so Life can read it and send from it.",
      line: "Signed out. Life can’t read it.",
      needsSignIn: true,
    };
  }
  if (isShort) {
    return {
      about:
        "Google didn’t allow everything Life asked for. Sign in again and tick every box.",
      line: "Google didn’t allow everything.",
      needsSignIn: true,
    };
  }
  const words = reads.join(", ");
  const about =
    words === ""
      ? `Life can ${SENDS}.`
      : `Life uses its ${listed(reads)}, and can ${SENDS}.`;
  if (isUnchecked === true) {
    return {
      about,
      line: "Life couldn’t check it just now.",
      needsSignIn: false,
    };
  }
  return {
    about,
    line:
      words === ""
        ? "Only to send mail"
        : words.charAt(0).toUpperCase() + words.slice(1),
    needsSignIn: false,
  };
}

/** One account in words (pure). `isShort`: Google refused part of what Life asks. */
export function googleAccountShownOf(
  account: GoogleAccount,
  isShort: boolean,
  now: Settings
): GoogleAccountShown {
  const uses = usesOf(account.address, now);
  const reads = [
    ...(uses.isRead ? ["mail"] : []),
    ...(uses.appointments || uses.pastDays ? ["calendar"] : []),
    ...(uses.tasks ? ["tasks"] : []),
    ...(uses.isRead ? ["contacts"] : []),
  ];
  return {
    ...standingOf(account, isShort, reads),
    address: account.address,
    removal: [
      "Life stops reading it and can’t send from it.",
      ...(uses.tasks
        ? ["Your to-do list is there: choose another one in Settings after."]
        : []),
      ...(uses.appointments
        ? ["Life stops adding appointments to its calendar."]
        : []),
      ...(uses.pastDays
        ? ["Life stops adding past days to its calendar."]
        : []),
      ...(uses.report ? ["The nightly report by email stops."] : []),
    ].join(" "),
  };
}

const summaryOf = (accounts: readonly GoogleAccountShown[]) => {
  if (accounts.length === 0) {
    return "None yet";
  }
  const needing = accounts.filter((a) => a.needsSignIn).length;
  const count =
    accounts.length === 1 ? "1 account" : `${accounts.length} accounts`;
  return needing === 0
    ? count
    : `${count}, ${needing} ${needing === 1 ? "needs" : "need"} you`;
};

/** Every Google account Life holds; refused when gog couldn't say, so a failed read is never "none". */
export async function readGoogleAccountsShown(
  run?: GogRunner
): Promise<GoogleAccountsShown> {
  // A failed read stays cached for minutes: his "Try again" asks again, once.
  const hadFailed = wasLastAccountsReadFailed();
  const held = hadFailed
    ? await readGoogleAccountsAfresh(run)
    : await readGoogleAccounts(run);
  if (held === undefined || (!hadFailed && wasLastAccountsReadFailed())) {
    throw new Error(UNREAD);
  }
  const short =
    (await readAccountsShortOfGrant(held, readGoogleConsentRevision(), run)) ??
    [];
  const now = settings();
  const accounts = held.map((a) =>
    googleAccountShownOf(a, short.includes(a.address), now)
  );
  return { accounts, summary: summaryOf(accounts) };
}

/**
 * Forgets one account's sign-in on this computer, then whatever his settings kept on it, so nothing goes on failing
 * against it. Asked again after a stop halfway, it finishes. What Life already remembers stays.
 */
export async function removeGoogleAccount(
  address: string,
  run?: GogRunner
): Promise<void> {
  const held = await readGoogleAccountsAfresh(run);
  if (held === undefined) {
    throw new Error(UNREAD);
  }
  const isIt = (a: GoogleAccount) =>
    a.address.toLowerCase() === address.toLowerCase();
  const account = held.find(isIt);
  if (account) {
    try {
      await gogJson(
        "auth",
        undefined,
        ["remove", account.address, "--force"],
        run
      );
    } catch (error) {
      throw new Error(`Life couldn’t remove ${account.address}. Try again.`, {
        cause: error,
      });
    }
    recordGoogleConsentRevision();
  }
  const now = settings();
  const uses = usesOf(address, now);
  const isLast = held.every(isIt);
  const changes = [
    ...(uses.appointments
      ? [{ key: "appointmentsCalendar", value: null }]
      : []),
    ...(uses.pastDays ? [{ key: "pastCalendar", value: null }] : []),
    ...(uses.report ? [{ key: "nightlyReportAccount", value: null }] : []),
    ...(uses.tasks ? [{ key: "todoList", value: null }] : []),
    // With no account left, a source still on would ask him to sign in for ever.
    ...(isLast && uses.isRead
      ? [
          {
            key: "sources",
            value: now.sources.filter((s) => s !== GOOGLE_SOURCE),
          },
        ]
      : []),
  ];
  if (changes.length > 0) {
    await changeSetting(changes, "removed a Google account", "tap", {
      by: "tap",
    });
  }
}
