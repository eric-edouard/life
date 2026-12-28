import { clock } from "../../core/clock";
import type { GoogleAccount } from "../../core/gog";
import { readGoogleAccounts, wasLastAccountsReadFailed } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { refusalOfWords } from "../../core/refused";
import { settings } from "../../core/settings";
import type { JobState } from "../../memory/runs/schedule";
import {
  forgetNightlyDeliveryFailure,
  readState,
  scheduleAt,
} from "../../memory/runs/schedule";
import {
  needsGoogleSignIn,
  reportAccountProblemOf,
} from "../../sources/mail/mail-nightly-report-send";
import { hasPairedPhone } from "../connector/oauth-store";

// How the nightly report's email stands: what Settings says of it, and what broken setup watches.

/** The report's last email: `unsure` when Gmail never said whether it went. */
export type ReportDelivery =
  | { at: string; state: "sent" | "unsure" }
  | { at: string; needsSignIn: boolean; state: "failed" };

/**
 * The last email to `account`, from the night's own record; undefined with email off, before a first one, and once his
 * sign-in mended a refused one (`settleReportSignIn`): the next night says. Pure.
 */
export function reportDeliveryOf(
  night: JobState | undefined,
  account: string | undefined
): ReportDelivery | undefined {
  if (account === undefined || night?.deliveryTo !== account) {
    return undefined;
  }
  const { deliveryError, deliveryFailedAt, deliveryOkAt } = night;
  if (deliveryError === undefined || deliveryFailedAt === undefined) {
    return deliveryOkAt === undefined
      ? undefined
      : { at: deliveryOkAt, state: "sent" };
  }
  if (refusalOfWords(deliveryError) === "may_have_gone") {
    return { at: deliveryFailedAt, state: "unsure" };
  }
  return {
    at: deliveryFailedAt,
    needsSignIn: needsGoogleSignIn(deliveryError),
    state: "failed",
  };
}

/** He signed `address` in to Google with every permission: a report refused for its sign-in no longer waits on him. */
export function settleReportSignIn(address: string) {
  try {
    forgetNightlyDeliveryFailure(
      scheduleAt(clock()),
      ({ error, to }) =>
        to.toLowerCase() === address.toLowerCase() && needsGoogleSignIn(error)
    );
  } catch (e) {
    // The sign-in itself went: the next night's email clears it instead.
    log("run.error", { ...errorOf(e), step: "report-sign-in" });
  }
}

/** The last email as it stands (`reportDeliveryOf`), with `night` read by the caller, or here. */
export const readReportDelivery = (
  now: Date,
  night: JobState | undefined = readState(scheduleAt(now))
) => reportDeliveryOf(night, settings().nightlyReportAccount);

/**
 * What Computer alerts draws: where alerts reach him, his Google accounts with whether each may send (none said while Google
 * can't be read), and the last email.
 */
export async function readNightlyReport(
  now: Date,
  readAccounts: () => Promise<readonly GoogleAccount[]> = () =>
    readGoogleAccounts(undefined, { persist: false })
) {
  const accounts = await readAccounts();
  const last = readReportDelivery(now);
  return {
    ...(wasLastAccountsReadFailed() || accounts.some((a) => a.isUnchecked)
      ? {}
      : {
          accounts: accounts.map((a) => ({
            address: a.address,
            canSend: reportAccountProblemOf(a.address, accounts) === undefined,
          })),
        }),
    alertsOn: hasPairedPhone() ? ("phone" as const) : ("computer" as const),
    ...(last === undefined ? {} : { last }),
  };
}
