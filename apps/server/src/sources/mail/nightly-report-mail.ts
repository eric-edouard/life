import type { SourceEvent } from "../../records/source";

// The nightly report goes from the owner's own Google account to that same address, so its sender says nothing and its
// body can come back cut or empty. Its whole subject has one exact form instead (`successReport`), read here to keep
// Life's own words out of memory.

const NIGHTLY_SUBJECT =
  /^Life · Nightly report · \d{1,2} [A-Z][a-z]{2} \d{4}$/u;

/** Whether a whole subject is the nightly report's: a reply, a forward and a note of his own never are. */
export const isNightlySubject = (subject: string) =>
  NIGHTLY_SUBJECT.test(subject);

/** Whether a mail is Life's own report: that exact subject, from him to himself alone (`marked`, `isToSelf`). */
export const isNightlyReportMail = (
  e: Pick<SourceEvent, "marked">,
  wholeSubject: string
) => e.marked === true && isNightlySubject(wholeSubject);
