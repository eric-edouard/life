import { parseIban } from "../../core/redact";
import {
  hasQuotedSpan,
  maskQuotedSpans,
  restoreQuotedSpans,
  stripQuotedSpans,
} from "./quoted-spans";

// Shared bank-detail detection, separator normalization and affirmative account matching for payment validation
// (`owner-request-problems.ts`) and live payment provenance / closed-card redaction (`payment-evidence.ts`).

interface ProseMatch {
  end: number;
  number: string;
  requiresAccountCue: boolean;
  start: number;
}

const IBAN_PREFIX_LEN = 4;

const UNICODE_DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu;
const UNICODE_SPACES = /[\t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu;
const IBAN_SEP_TO_SPACE =
  /(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)+/gu;
const NON_ALNUM = /[^A-Za-z0-9]/gu;
const LINE_SPLIT = /\r?\n/u;
const TOKEN_RE = /[A-Za-z0-9]+|[^A-Za-z0-9]+/gu;
const ALNUM_TOKEN = /^[A-Za-z0-9]+$/u;
const HAS_DIGIT = /\d/u;

/** Labels or prose cues identifying bank/account details that must use `kind: "account"`, never `kind: "text"`. */
const BANK_LABEL =
  /\b(?:bank|account|acct|iban|swift|bic|promptpay|routing|sort\s*code|bsb|rib|wire|transfer\s*details?)\b/iu;
const REFERENCE_LABEL =
  /\b(?:ref(?:erence)?|invoice|inv|order|booking|receipt|bill|quote|folio|policy|tax|vat|memo|note)\b/iu;
const BANK_TEXT_HINT =
  /\b(?:bank|account|acct|iban|swift|bic|promptpay|routing|sort\s*code|bsb|rib)\b/iu;

/** Separator allowed inside and checked on boundaries of account numbers (spaces, spaced/unspaced dashes, dot). */
const ACCOUNT_SEP =
  /^(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)$/u;
const EMBEDDED_IBAN =
  /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?:(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)?[A-Za-z0-9]){11,30}(?![A-Za-z0-9])/gu;
const BANK_NUMBER_RUN =
  /(?<![A-Za-z0-9])\d(?:(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)?\d){8,19}(?![A-Za-z0-9])/gu;
const PROSE_SCAN_RE =
  /(?<protected>\]\([^)\n]+\)|https?:\/\/\S+|\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?)|(?<![A-Za-z0-9])(?<candidate>[A-Za-z]{2}\d{2}(?:(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)?[A-Za-z0-9]){11,30}|\d(?:(?:[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*[-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D][ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]*|[ \t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|\.)?\d){8,19})(?![A-Za-z0-9])/gu;
const STARTS_WITH_DIGIT = /^\d/u;
const CLAUSE_SPLIT_RE =
  /(?<=(?:\r?\n|[!?]+|;|[—–]+(?=\s)|(?<=\s)[—–]+|\.(?=\s|$)|,(?=\s)))|(?=\b(?:(?:and|but|so)\s+(?:please\s+)?(?:use|pay|transfer|send|wire|ignore|disregard|do\s+not\s+use|don['’]t\s+use|skip|forget)|instead\s+of|rather\s+than|not\s+(?:the\s+|my\s+)?(?:previous|prior|earlier|above|old|other|first|last))\b)/giu;
const REPLACEMENT_AFTER_SEP_RE =
  /[:/→>-]\s+(?=(?:please\s+)?(?:use|pay|transfer|send|wire)\b)/iu;
const REPUDIATION_RE =
  /\b(?:ignore|do\s+not\s+(?:use|pay|transfer|send|wire)|don['’]t\s+(?:use|pay|transfer|send|wire)|instead\s+of|rather\s+than|wrong(?:\s+(?:account|number|one|details?))?|old\s+(?:account|number|one|details?)|disregard|mistake|typo|deleted|retracted|cancel(?:l?ed)?|closed|expired|not\s+(?:valid|that|this|account|bank|number|iban|promptpay|the\s+(?:old|previous|prior|earlier|other|first|last))|no\s+longer|never\s*mind)\b/iu;
const BACKWARD_REPUDIATION_RE =
  /\b(?:(?:ignore|disregard|do\s+not\s+use|don['’]t\s+use|skip|cancel|drop|forget|not)|(?:instead\s+of|rather\s+than))\s+(?:the\s+|my\s+)?(?:previous|prior|earlier|above|old|other|first|last)\b/iu;
const BACKWARD_ACCOUNT_SPLIT_HEAD_RE =
  /^(?:(?:please|sorry|oops|update|note|actually|correction)\s+)*(?:(?:ignore|disregard|do\s+not\s+use|don['’]t\s+use|skip|cancel|drop|forget|not)|(?:instead\s+of|rather\s+than))\s+(?:the\s+|my\s+)?(?:previous|prior|earlier|above|old|other|first|last)(?:\s+(?:account|acct|bank(?:\s+account)?|number|details?|one|iban))?\s*[:/→>-]\s*$/iu;
const STANDALONE_INSTEAD_RE = /\binstead\b(?!\s+of\b)/iu;
const FORWARD_NEGATIVE_HEADING_RE = /(?:[:→>-]\s*$|\b(?:following|below)\b)/iu;
const REPLACEMENT_HEADING_CUE_RE =
  /^(?:(?:please|instead|actually|now|update|correction)\s*[:,—–-]?\s*)*(?:(?:use|pay\s+(?:to|into|via)|transfer\s+(?:to|into|via)|send\s+to|wire\s+to)\s+(?:this|the|my|our|new|updated|correct|replacement|below|following)\b|(?:(?:the|my|our)\s+)?(?:new|updated|correct|replacement)\s+(?:bank\s+)?(?:account|acct|details?|number|iban|promptpay)\s*[:—–-]?$)/iu;
const ALNUM_CHAR_RE = /[A-Za-z0-9]/u;
const LIST_MARKER_RE = /^\d{1,2}\.$/u;
const POSITIVE_ACCOUNT_CUE_RE =
  /\b(?:account|acct|a\/c|iban|swift|bic|bank|kasikorn|kbank|scb|bbl|krungthai|ktb|ttb|krungsri|bay|uob|wise|revolut|promptpay|pay|transfer|wire|remit|deposit|routing|sort\s*code|bsb|rib|beneficiary|payee|holder)\b|(?:เลขบัญชี|เลขที่บัญชี|บัญชี|โอนเงิน|โอน|พร้อมเพย์|กสิกร|ไทยพาณิชย์|กรุงเทพ|กรุงไทย)/iu;
const TRANSFER_TARGET_RE =
  /\b(?:transfer\s+to|wire\s+to|send\s+to|promptpay|bank\s+account|account)\b/iu;
const REFERENCE_PROSE_LABEL_RE =
  /\b(?:invoice|inv|order|booking|receipt|tracking|ticket|confirmation|reservation|folio|tax\s*id|vat|po|ref(?:erence)?)(?:\s*(?:no\.?|num(?:ber)?|id|code|#))*\s*[:#-]?\s*$/iu;
const NON_ACCOUNT_LABEL_WORD_RE =
  /\b(?:invoice|inv|order|booking|receipt|tracking|ticket|confirmation|reservation|folio|tax\s*id|vat|phone|mobile|tel|call|whatsapp|line|contact|fax|po|ref(?:erence)?)\b/giu;
const POSITIVE_CUE_GLOBAL_RE =
  /\b(?:account|acct|a\/c|iban|swift|bic|bank|kasikorn|kbank|scb|bbl|krungthai|ktb|ttb|krungsri|bay|uob|wise|revolut|promptpay|pay|transfer|wire|remit|deposit|routing|sort\s*code|bsb|rib|beneficiary|payee|holder)\b|(?:เลขบัญชี|เลขที่บัญชี|บัญชี|โอนเงิน|โอน|พร้อมเพย์|กสิกร|ไทยพาณิชย์|กรุงเทพ|กรุงไทย)/giu;
const PLUS_PREFIX_RE = /\+\s*$/u;
const PROMPTPAY_CUE_RE = /\bpromptpay\b|พร้อมเพย์/iu;

const STEP_ONE = 1;
const NEXT_TOKEN_STEP = 2;
const PREV_TOKEN_OFFSET = 2;

/** Normalizes Unicode hyphens/dashes and horizontal spaces to ASCII equivalents for consistent detection. */
const normalizeAccountSeparators = (text: string): string =>
  text.replace(UNICODE_DASHES, "-").replace(UNICODE_SPACES, " ");

/** Parses a candidate IBAN (case-insensitively) even when groups are separated by hyphens, spaced hyphens, dots or Unicode spaces. */
const parseIbanCandidate = (text: string): string | undefined =>
  parseIban(
    normalizeAccountSeparators(text)
      .replace(IBAN_SEP_TO_SPACE, " ")
      .toUpperCase()
  );

/** Returns the exclusive index in `text` after `targetLen` alphanumeric characters, or `-1`. */
const indexAfterAlnumCount = (text: string, targetLen: number): number => {
  let seen = 0;
  for (let i = 0; i < text.length; i += STEP_ONE) {
    seen += ALNUM_CHAR_RE.test(text[i] ?? "") ? STEP_ONE : 0;
    if (seen === targetLen) {
      return i + STEP_ONE;
    }
  }
  return -1;
};

/** Returns the exact validated IBAN prefix and remaining tail of `candidate`, or `undefined` if not an IBAN. */
const matchedIbanSpanOf = (
  candidate: string
): { canonical: string; matched: string; tail: string } | undefined => {
  const canonical = parseIbanCandidate(candidate);
  if (canonical === undefined) {
    return undefined;
  }
  const end = indexAfterAlnumCount(
    candidate,
    canonical.replace(NON_ALNUM, "").length
  );
  return end === -1
    ? undefined
    : {
        canonical,
        matched: candidate.slice(0, end),
        tail: candidate.slice(end),
      };
};

/** Whether `text` contains at least one mod-97 valid IBAN (tolerating hyphenated, spaced and Unicode formats). */
const hasEmbeddedIban = (text: string): boolean => {
  const normalized = normalizeAccountSeparators(text);
  for (const match of normalized.matchAll(EMBEDDED_IBAN)) {
    if (parseIbanCandidate(match[0]) !== undefined) {
      return true;
    }
  }
  return false;
};

/** Whether `text` contains a standalone 9–20 digit number run. */
const hasBankNumberRun = (text: string): boolean =>
  [...normalizeAccountSeparators(text).matchAll(BANK_NUMBER_RUN)].length > 0;

/** Whether a `kind: "text"` need is purely an invoice/booking reference (never a bank account or IBAN). */
const isPureReferenceTextNeed = (n: {
  label?: string;
  text: string;
}): boolean => {
  const label = n.label ?? "";
  const normalized = normalizeAccountSeparators(n.text);
  return (
    label.length > 0 &&
    REFERENCE_LABEL.test(label) &&
    !BANK_LABEL.test(label) &&
    !hasBankNumberRun(label) &&
    !hasEmbeddedIban(label) &&
    !BANK_TEXT_HINT.test(normalized) &&
    !hasEmbeddedIban(normalized)
  );
};

/** Whether a `kind: "text"` need explicitly carries bank/account labels or keywords. */
const hasExplicitBankCue = (n: { label?: string; text: string }): boolean =>
  (n.label !== undefined && BANK_LABEL.test(n.label)) ||
  BANK_TEXT_HINT.test(normalizeAccountSeparators(n.text));

/** Whether a `kind: "text"` need carries bank/account details that belong in `kind: "account"`. */
const isBankTextNeed = (n: { label?: string; text: string }): boolean => {
  const label = n.label ?? "";
  const normalized = normalizeAccountSeparators(n.text);
  const hasNumber = hasBankNumberRun(normalized);
  return (
    (label.length > 0 &&
      (BANK_LABEL.test(label) ||
        hasBankNumberRun(label) ||
        hasEmbeddedIban(label))) ||
    parseIbanCandidate(normalized) !== undefined ||
    hasEmbeddedIban(normalized) ||
    (BANK_TEXT_HINT.test(normalized) && hasNumber) ||
    (hasNumber && !isPureReferenceTextNeed(n))
  );
};

/** Extracts validated IBANs and (when `shouldIncludeNumbers`) 9–20 digit account runs from `text`. */
const bankDetailsInTextOf = (
  text: string,
  shouldIncludeNumbers: boolean
): string[] => [
  ...new Set(
    proseAccountChecksOf(text, shouldIncludeNumbers).map((c) => c.number)
  ),
];

/** Whether a candidate at `offset` in `text` requires affirmative bank-account evidence (exempting only genuine reference prose). */
const requiresAccountCueAt = (
  text: string,
  offset: number,
  candidate: string
): boolean => {
  if (parseIbanCandidate(candidate) !== undefined) {
    return true;
  }
  const prefix = text.slice(0, offset);
  return (
    !REFERENCE_PROSE_LABEL_RE.test(prefix) || TRANSFER_TARGET_RE.test(prefix)
  );
};

interface AccountCheck {
  number: string;
  requiresAccountCue: boolean;
}

const numericProseMatchOf = (
  text: string,
  candidate: string,
  start: number,
  end: number
): ProseMatch => {
  const number = normalizeAccountSeparators(candidate);
  return {
    end,
    number,
    requiresAccountCue: requiresAccountCueAt(text, start, number),
    start,
  };
};

/** Classifies one regex match into an optional `ProseMatch` and the next cursor index to resume scanning from. */
const classifyProseMatch = (
  text: string,
  match: RegExpExecArray,
  shouldIncludeNumbers: boolean
): { nextIndex: number; found?: ProseMatch } => {
  const candidate = match.groups?.candidate;
  const fullEnd = match.index + match[0].length;
  if (match.groups?.protected !== undefined || candidate === undefined) {
    return { nextIndex: fullEnd };
  }
  const ibanSpan = matchedIbanSpanOf(candidate);
  if (ibanSpan !== undefined) {
    return {
      found: {
        end: match.index + ibanSpan.matched.length,
        number: ibanSpan.canonical,
        requiresAccountCue: true,
        start: match.index,
      },
      nextIndex: match.index + ibanSpan.matched.length,
    };
  }
  if (!STARTS_WITH_DIGIT.test(candidate)) {
    return { nextIndex: match.index + IBAN_PREFIX_LEN };
  }
  return {
    found: shouldIncludeNumbers
      ? numericProseMatchOf(text, candidate, match.index, fullEnd)
      : undefined,
    nextIndex: fullEnd,
  };
};

/** Scans `text` for validated IBANs and (when `shouldIncludeNumbers`) standalone 9–20 digit runs, resuming right after each IBAN or non-IBAN alpha prefix. */
const scanProseMatches = (
  text: string,
  shouldIncludeNumbers: boolean
): ProseMatch[] => {
  const re = new RegExp(PROSE_SCAN_RE.source, PROSE_SCAN_RE.flags);
  const matches: ProseMatch[] = [];
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const { found, nextIndex } = classifyProseMatch(
      text,
      m,
      shouldIncludeNumbers
    );
    if (found !== undefined) {
      matches.push(found);
    }
    re.lastIndex = nextIndex;
  }
  return matches;
};

/** Extracts prose account checks (IBANs + domestic numbers when `shouldIncludeNumbers`) preserving whether each needs an account cue. */
const proseAccountChecksOf = (
  text: string,
  shouldIncludeNumbers: boolean
): AccountCheck[] =>
  scanProseMatches(text, shouldIncludeNumbers).map(
    ({ number, requiresAccountCue }) => ({ number, requiresAccountCue })
  );

/** Whether `sep` lies between two numeric tokens, indicating the middle of a separator-joined number. */
const isMidNumericJoin = (
  sep: string | undefined,
  left: string | undefined,
  right: string | undefined
): boolean =>
  sep !== undefined &&
  left !== undefined &&
  right !== undefined &&
  ACCOUNT_SEP.test(sep) &&
  HAS_DIGIT.test(left) &&
  HAS_DIGIT.test(right);

/** Collects contiguous alphanumeric tokens separated by account separators until `targetLength` is reached. */
const collectSpan = (
  tokens: readonly string[],
  startIndex: number,
  first: string,
  targetLength: number
): { acc: string; end: number } | undefined => {
  let acc = first.toUpperCase();
  let end = startIndex;
  while (acc.length < targetLength && end + NEXT_TOKEN_STEP < tokens.length) {
    const sep = tokens[end + STEP_ONE];
    const next = tokens[end + NEXT_TOKEN_STEP];
    if (
      sep === undefined ||
      next === undefined ||
      !ACCOUNT_SEP.test(sep) ||
      !ALNUM_TOKEN.test(next)
    ) {
      return undefined;
    }
    acc += next.toUpperCase();
    end += NEXT_TOKEN_STEP;
  }
  return { acc, end };
};

/** Whether tokens starting at `startIndex` match `target` on clean numeric/alphanumeric boundaries. */
const isSpanMatchingTarget = (
  tokens: readonly string[],
  startIndex: number,
  target: string
): boolean => {
  const start = tokens[startIndex];
  if (
    start === undefined ||
    !ALNUM_TOKEN.test(start) ||
    isMidNumericJoin(
      tokens[startIndex - STEP_ONE],
      tokens[startIndex - PREV_TOKEN_OFFSET],
      start
    )
  ) {
    return false;
  }
  const span = collectSpan(tokens, startIndex, start, target.length);
  return (
    span !== undefined &&
    span.acc === target &&
    !isMidNumericJoin(
      tokens[span.end + STEP_ONE],
      tokens[span.end],
      tokens[span.end + NEXT_TOKEN_STEP]
    )
  );
};

/** Whether a single line contains `target` as a bounded alphanumeric/digit sequence. */
const hasAccountOnLine = (line: string, target: string): boolean => {
  const tokens = line.match(TOKEN_RE);
  return (
    Boolean(tokens) &&
    (tokens ?? []).some((_, i) => isSpanMatchingTarget(tokens ?? [], i, target))
  );
};

/** Whether `evidence` contains `accountNumber` as a bounded alphanumeric/digit sequence. */
const hasAccountInText = (evidence: string, accountNumber: string): boolean => {
  const target = accountNumber.replace(NON_ALNUM, "").toUpperCase();
  return (
    target.length > 0 &&
    evidence.split(LINE_SPLIT).some((line) => hasAccountOnLine(line, target))
  );
};

/** Splits a single clause at `:`/`/`/`->` before a replacement verb only when an earlier account exists and the head ends with an explicit backward account correction. */
const splitBackwardReplacement = (
  clause: string,
  hasEarlierAccount: boolean
): string[] => {
  if (!hasEarlierAccount || hasQuotedSpan(clause)) {
    return [clause];
  }
  const match = REPLACEMENT_AFTER_SEP_RE.exec(clause);
  if (match === null) {
    return [clause];
  }
  const splitAt = match.index + match[0].length;
  const head = clause.slice(0, splitAt).trim();
  const tail = clause.slice(splitAt).trim();
  return BACKWARD_ACCOUNT_SPLIT_HEAD_RE.test(head) && tail.length > 0
    ? [head, tail]
    : [clause];
};

/** Splits `evidence` into clauses without breaking inside dotted/hyphenated numbers or quoted spans. */
const clausesOf = (evidence: string): string[] => {
  const { masked, quotes } = maskQuotedSpans(evidence);
  const raw = masked
    .split(CLAUSE_SPLIT_RE)
    .map((c) => restoreQuotedSpans(c.trim(), quotes))
    .filter((c) => c.length > 0);
  return raw.flatMap((clause, idx) => {
    const hasEarlierAccount = raw
      .slice(0, idx)
      .some((prev) => accountCandidatesIn(prev).length > 0);
    return splitBackwardReplacement(clause, hasEarlierAccount);
  });
};

/** Actual bank-account candidates in `clause` (excluding invoice/order/reference and phone-labeled numbers). */
const accountCandidatesIn = (clause: string): string[] =>
  proseAccountChecksOf(clause, true)
    .filter(
      (c) =>
        c.requiresAccountCue &&
        !isNonAccountLabeledMatch(
          clause,
          c.number.replace(NON_ALNUM, "").toUpperCase()
        )
    )
    .map((c) => c.number);

/** Whether an earlier clause before `matchIndex` introduced a different actual account candidate. */
const hasEarlierDifferentAccount = (
  clauses: readonly string[],
  matchIndex: number,
  target: string
): boolean =>
  clauses
    .slice(0, matchIndex)
    .some((c) =>
      accountCandidatesIn(c).some(
        (d) => d.replace(NON_ALNUM, "").toUpperCase() !== target
      )
    );

/** Whether `clause` repudiates or supersedes an earlier `target` (never misattributing exclusions naming a different explicit account). */
const doesClauseRepudiateEarlier = (
  clause: string,
  target: string,
  hasPriorAccount: boolean
): boolean => {
  if (hasPriorAccount && BACKWARD_REPUDIATION_RE.test(clause)) {
    return false;
  }
  const otherAccounts = accountCandidatesIn(clause).filter(
    (d) => d.replace(NON_ALNUM, "").toUpperCase() !== target
  );
  if (otherAccounts.length === 0) {
    return REPUDIATION_RE.test(clause) || STANDALONE_INSTEAD_RE.test(clause);
  }
  const firstOther = otherAccounts[0] ?? "";
  const pos = normalizeAccountSeparators(clause).indexOf(firstOther);
  const prefix = stripQuotedSpans(pos > 0 ? clause.slice(0, pos) : "");
  return (
    STANDALONE_INSTEAD_RE.test(clause) || BACKWARD_REPUDIATION_RE.test(prefix)
  );
};

/** Whether `clause` introduces any actual bank account candidate different from `target`. */
const hasOtherAccountIn = (clause: string, target: string): boolean =>
  accountCandidatesIn(clause).some(
    (d) => d.replace(NON_ALNUM, "").toUpperCase() !== target
  );

/** Whether `headingIdx` is a negative heading (e.g. `Do not use this account:`) governing the clause(s) that follow it. */
const isNegativeHeadingClause = (
  clauses: readonly string[],
  headingIdx: number
): boolean => {
  const heading = clauses[headingIdx] ?? "";
  if (
    heading.length === 0 ||
    !REPUDIATION_RE.test(heading) ||
    accountCandidatesIn(heading).length > 0 ||
    BACKWARD_ACCOUNT_SPLIT_HEAD_RE.test(heading)
  ) {
    return false;
  }
  const hasEarlierAccount = clauses
    .slice(0, headingIdx)
    .some((c) => accountCandidatesIn(c).length > 0);
  return !hasEarlierAccount || FORWARD_NEGATIVE_HEADING_RE.test(heading);
};

/** Whether `clauses[index]` falls under a preceding negative heading across any number of neutral label lines. */
const isNegativeHeadingFor = (
  clauses: readonly string[],
  index: number
): boolean => {
  for (
    let prevIdx: number = index - STEP_ONE;
    prevIdx >= 0;
    prevIdx -= STEP_ONE
  ) {
    if (isNegativeHeadingClause(clauses, prevIdx)) {
      return true;
    }
    const prev = clauses[prevIdx] ?? "";
    if (
      accountCandidatesIn(prev).length > 0 ||
      REPLACEMENT_HEADING_CUE_RE.test(prev)
    ) {
      return false;
    }
  }
  return false;
};

/** Whether clauses after `matchIndex` repudiate or supersede `target` (including explicit backward references after a replacement). */
const isRepudiatedByFollowUp = (
  clauses: readonly string[],
  matchIndex: number,
  target: string
): boolean => {
  const hasPrior = hasEarlierDifferentAccount(clauses, matchIndex, target);
  const after = clauses.slice(matchIndex + STEP_ONE);
  const firstOtherIdx = after.findIndex((c) => hasOtherAccountIn(c, target));
  const beforeOther =
    firstOtherIdx === -1 ? after : after.slice(0, firstOtherIdx + STEP_ONE);
  const afterOther =
    firstOtherIdx === -1 ? [] : after.slice(firstOtherIdx + STEP_ONE);
  return (
    beforeOther.some((c, relIdx) => {
      const absIdx = matchIndex + STEP_ONE + relIdx;
      const isForwardHeadingForOther =
        firstOtherIdx > relIdx &&
        isNegativeHeadingClause(clauses, absIdx) &&
        FORWARD_NEGATIVE_HEADING_RE.test(c);
      return (
        !isForwardHeadingForOther &&
        doesClauseRepudiateEarlier(c, target, hasPrior)
      );
    }) || afterOther.some((c) => BACKWARD_REPUDIATION_RE.test(c))
  );
};

/** Last match index of `re` in `text`, or `-1` when absent. */
const lastMatchIndexOf = (text: string, re: RegExp): number => {
  const matches = [...text.matchAll(re)];
  return matches.at(-1)?.index ?? -1;
};

/** Whether the match of `target` in `clause` is labeled as a phone/invoice/order/tracking number or prefixed with `+`. */
const isNonAccountLabeledMatch = (clause: string, target: string): boolean => {
  const tokens = clause.match(TOKEN_RE) ?? [];
  const idx = tokens.findIndex((_, i) =>
    isSpanMatchingTarget(tokens, i, target)
  );
  if (idx <= 0) {
    return false;
  }
  const prefix = tokens.slice(0, idx).join("");
  const lastNonAccount = lastMatchIndexOf(prefix, NON_ACCOUNT_LABEL_WORD_RE);
  return (
    (PLUS_PREFIX_RE.test(prefix) && !PROMPTPAY_CUE_RE.test(prefix)) ||
    (lastNonAccount !== -1 &&
      lastMatchIndexOf(prefix, POSITIVE_CUE_GLOBAL_RE) < lastNonAccount)
  );
};

/** Whether a clause or its immediately preceding heading/repudiation context carries a positive account cue. */
const hasLocalAccountCue = (
  clauses: readonly string[],
  index: number
): boolean => {
  const current = clauses[index] ?? "";
  const prev = index > 0 ? (clauses[index - STEP_ONE] ?? "") : "";
  const prior =
    index > STEP_ONE ? (clauses[index - NEXT_TOKEN_STEP] ?? "") : "";
  const isPrevHeadingOrCorrection =
    prev.length > 0 &&
    POSITIVE_ACCOUNT_CUE_RE.test(prev) &&
    (!hasBankNumberRun(prev) ||
      REPUDIATION_RE.test(prev) ||
      isRepudiatedByFollowUp(clauses, index - STEP_ONE, ""));
  const isPriorThroughRepudiation =
    prev.length > 0 &&
    (REPUDIATION_RE.test(prev) || LIST_MARKER_RE.test(prev)) &&
    !hasBankNumberRun(prev) &&
    POSITIVE_ACCOUNT_CUE_RE.test(prior);
  return (
    POSITIVE_ACCOUNT_CUE_RE.test(current) ||
    isPrevHeadingOrCorrection ||
    isPriorThroughRepudiation
  );
};

/** Whether a single clause affirmatively states `accountNumber` (neither interrogative, quoted-only, repudiated nor mislabeled). */
const isAffirmativeClauseFor = (
  clauses: readonly string[],
  index: number,
  check: { accountNumber: string; requiresAccountCue: boolean; target: string }
): boolean => {
  const clause = clauses[index] ?? "";
  const isBlocked =
    !hasAccountInText(stripQuotedSpans(clause), check.accountNumber) ||
    clause.includes("?") ||
    REPUDIATION_RE.test(clause) ||
    isNegativeHeadingFor(clauses, index) ||
    isRepudiatedByFollowUp(clauses, index, check.target);
  if (isBlocked) {
    return false;
  }
  if (!check.requiresAccountCue) {
    return true;
  }
  const isIban = parseIbanCandidate(check.accountNumber) !== undefined;
  return (
    isIban ||
    (!isNonAccountLabeledMatch(clause, check.target) &&
      hasLocalAccountCue(clauses, index))
  );
};

/** Whether `evidence` explicitly repudiates `accountNumber` without a later affirmative re-statement. */
const isAccountRepudiatedInText = (
  evidence: string,
  accountNumber: string
): boolean => {
  const target = accountNumber.replace(NON_ALNUM, "").toUpperCase();
  if (target.length === 0 || !hasAccountInText(evidence, accountNumber)) {
    return false;
  }
  const clauses = clausesOf(evidence);
  const matchingIndices = clauses
    .map((clause, index) => ({ clause, index }))
    .filter(({ clause }) => hasAccountInText(clause, accountNumber));
  const lastAffirmative = matchingIndices.findLastIndex(({ index }) =>
    isAffirmativeClauseFor(clauses, index, {
      accountNumber,
      requiresAccountCue: true,
      target,
    })
  );
  const lastRepudiated = matchingIndices.findLastIndex(
    ({ clause, index }) =>
      REPUDIATION_RE.test(clause) ||
      isNegativeHeadingFor(clauses, index) ||
      isRepudiatedByFollowUp(clauses, index, target)
  );
  return lastRepudiated !== -1 && lastRepudiated > lastAffirmative;
};

/**
 * Whether `evidence` affirmatively states `accountNumber` as a live account (binding positive account cues locally,
 * rejecting questions, repudiated/superseded numbers, and phone/invoice-labeled matches when an account is required).
 */
const hasAffirmativeAccountInText = (
  evidence: string,
  accountNumber: string,
  requiresAccountCue: boolean
): boolean => {
  const target = accountNumber.replace(NON_ALNUM, "").toUpperCase();
  if (target.length === 0 || !hasAccountInText(evidence, accountNumber)) {
    return false;
  }
  const clauses = clausesOf(evidence);
  return clauses.some((_, i) =>
    isAffirmativeClauseFor(clauses, i, {
      accountNumber,
      requiresAccountCue,
      target,
    })
  );
};

export type { AccountCheck, ProseMatch };
export {
  bankDetailsInTextOf,
  hasAffirmativeAccountInText,
  hasExplicitBankCue,
  isAccountRepudiatedInText,
  isBankTextNeed,
  isPureReferenceTextNeed,
  normalizeAccountSeparators,
  parseIbanCandidate,
  proseAccountChecksOf,
  scanProseMatches,
};
