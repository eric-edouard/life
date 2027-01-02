import { expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GMAIL_SCOPE, GMAIL_SEND_SCOPE } from "../../core/gog";
import type { GoogleAccount } from "../../core/gog";
import type { Run } from "./gmail-send";
import { isNightlyReportMail } from "./mail-nightly-report";
import {
  mailNightlyReport,
  needsGoogleSignIn,
} from "./mail-nightly-report-send";

const ADA = "ada@example.com";
const HELD: GoogleAccount[] = [
  { address: ADA, scopes: [GMAIL_SEND_SCOPE], valid: true },
];
const REPORT = {
  file: "nightly-1.html",
  html: "<p>Whole</p>",
  subject: "Life · Nightly report · 28 Dec 2026",
  text: "Whole",
};
const staging = mkdtempSync(join(tmpdir(), "report-send-"));
const OK: Run = { code: 0, killed: null, stderr: "", stdout: '{"id":"g1"}' };

const sendWith = (
  answer: Partial<Run> = {},
  report = REPORT,
  held: GoogleAccount[] | undefined = HELD
) => {
  const calls: string[][] = [];
  const run = mock((cmd: string[]) => {
    calls.push(cmd);
    const page = cmd.find((a) => a.startsWith("--attach="))?.slice(9) ?? "";
    expect(readFileSync(page, "utf8")).toBe(REPORT.html);
    return Promise.resolve({ ...OK, ...answer });
  });
  const sent = mailNightlyReport(ADA, report, {
    accounts: () => Promise.resolve(held),
    run,
    staging,
  });
  return { calls, sent };
};

test("nightly-report-by-email: one mail, from his account to itself, the page attached, nothing left behind", async () => {
  const { calls, sent } = sendWith();
  expect(await sent).toBe("gmail:g1");
  expect(calls).toHaveLength(1);
  const args = calls[0] ?? [];
  expect(args.filter((a) => /^--(?:to|cc|bcc|from)=/u.test(a))).toEqual([
    `--to=${ADA}`,
    `--from=${ADA}`,
  ]);
  expect(args).toContain("--verbose=true");
  expect(args).toContain(`--subject=${REPORT.subject}`);
  expect(readdirSync(staging)).toEqual([]);
  expect(existsSync(staging)).toBe(true);
});

test("nightly-report-by-email: any other subject, an account gone, without sending or unread never reaches gog", async () => {
  const cases: [typeof REPORT, GoogleAccount[]][] = [
    [{ ...REPORT, subject: "Hello" }, HELD],
    [{ ...REPORT, subject: `Re: ${REPORT.subject}` }, HELD],
    [REPORT, []],
    [REPORT, [{ address: ADA, scopes: [GMAIL_SCOPE], valid: true }]],
    [REPORT, [{ address: ADA, isUnchecked: true, scopes: [], valid: false }]],
  ];
  for (const [report, held] of cases) {
    const { calls, sent } = sendWith({}, report, held);
    await expect(sent).rejects.toThrow("not sent");
    expect(calls).toEqual([]);
  }
});

test("nightly-report-by-email: a refused sign-in is his to mend; an answer that never came may have gone", async () => {
  const diagnostics =
    'level=DEBUG msg="creating client options with custom scopes" serviceLabel=gmail';
  const afterRetry = await sendWith({
    code: 4,
    stderr: `${diagnostics}\nlevel=DEBUG msg="server error, retrying" status=500 attempt=1`,
  }).sent.catch(String);
  expect(afterRetry).toContain("may have gone");
  expect(needsGoogleSignIn(afterRetry)).toBe(false);
  const refused = await sendWith({
    code: 4,
    stderr: diagnostics,
  }).sent.catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  expect(refused).toContain("not sent");
  expect(needsGoogleSignIn(refused)).toBe(true);
  const unsure = await sendWith({ code: 1, killed: "SIGTERM" }).sent.catch(
    String
  );
  expect(unsure).toContain("may have gone");
  expect(needsGoogleSignIn(unsure)).toBe(false);
  expect(needsGoogleSignIn("may have gone: Sign in with Google again")).toBe(
    false
  );
  expect(
    needsGoogleSignIn("not sent: timeout reading Sign in with Google again")
  ).toBe(false);
  expect(
    needsGoogleSignIn("not sent: Sign in with Google again: old detail")
  ).toBe(true);
});

test("nightly-report-by-email: only that exact mail from him to himself is Life's own; his replies, forwards and notes stay his", () => {
  expect(isNightlyReportMail({ marked: true }, REPORT.subject)).toBe(true);
  expect(isNightlyReportMail({ marked: false }, REPORT.subject)).toBe(false);
  for (const subject of [
    `Re: ${REPORT.subject}`,
    `Fwd: ${REPORT.subject}`,
    `${REPORT.subject} notes`,
    "Nightly report",
  ]) {
    expect(isNightlyReportMail({ marked: true }, subject)).toBe(false);
  }
});
