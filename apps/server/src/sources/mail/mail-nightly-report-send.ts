import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import type { GoogleAccount } from "../../core/gog";
import {
  GMAIL_SEND_SCOPE,
  gogCall,
  hasGrant,
  readGoogleAccountsAfresh,
} from "../../core/gog";
import { exec } from "../../core/proc";
import { notSent, refusalDetailOf, refusalOfWords } from "../../core/refused";
import type { Options } from "./gmail-send";
import { answerOf, GMAIL_SEND, reauthorize, SIGN_IN_AGAIN } from "./gmail-send";
import { isNightlySubject } from "./mail-nightly-report";

// The nightly report by email: from his own Google account to that same address, while he has it on
// (`nightlyReportAccount`). The one mail Life sends with no card, so it can say nothing else and go nowhere else.

/** Whether only a new sign-in mends what a send said (`reauthorize`). */
export const needsGoogleSignIn = (words: string) =>
  refusalOfWords(words) === "not_sent" &&
  refusalDetailOf(words).startsWith(SIGN_IN_AGAIN);

/** What keeps `account` from mailing his report: an account Life no longer holds, or one signed in without sending. */
export function reportAccountProblemOf(
  account: string,
  held: readonly GoogleAccount[] | undefined
): string | undefined {
  const own = held?.find(
    (a) => a.address.toLowerCase() === account.toLowerCase()
  );
  if (held === undefined || own?.isUnchecked === true) {
    return "Google couldn't be reached";
  }
  return own && hasGrant(own, GMAIL_SEND_SCOPE)
    ? undefined
    : reauthorize(account);
}

/**
 * Mails the nightly report from `account` to that same address, once, never retried: it takes no recipient, and a
 * subject that isn't the report's is refused, so nothing else can leave this way. `not sent` when it surely did not
 * go, `may have gone` when gog can't say.
 * Privacy: the report's words go to Google, into his own mailbox alone, while `nightlyReportAccount` is set (SECURITY.md).
 */
export async function mailNightlyReport(
  account: string,
  report: { file: string; html: string; subject: string; text: string },
  {
    accounts = () => readGoogleAccountsAfresh(),
    run = (cmd, o) => exec(cmd, o),
    staging = tmpdir(),
  }: Pick<Options, "run" | "staging"> & {
    accounts?: () => Promise<GoogleAccount[] | undefined>;
  } = {}
): Promise<string> {
  if (!isNightlySubject(report.subject)) {
    throw notSent("only the nightly report is mailed");
  }
  const problem = reportAccountProblemOf(account, await accounts());
  if (problem !== undefined) {
    throw notSent(problem);
  }
  const folder = await mkdtemp(join(staging, "life-report-"));
  try {
    const [body, html] = [
      join(folder, "report.txt"),
      join(folder, report.file),
    ];
    await writeFile(body, report.text, { mode: 0o600 });
    await writeFile(html, report.html, { mode: 0o600 });
    const [cmd, { env }] = gogCall("gmail", account, [
      ...GMAIL_SEND,
      `--to=${account}`,
      `--from=${account}`,
      `--subject=${report.subject}`,
      `--body-file=${body}`,
      `--body-html-file=${html}`,
      // A mailbox can cut a long body: the page itself is always whole.
      `--attach=${html}`,
    ]);
    return answerOf(await run(cmd, { env, timeout: 3 * MIN }), account);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}
