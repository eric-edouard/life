import { digitsOf } from "./phone-digits";

// Strips secrets from source text before any model sees it. Notes, reminders and mail sometimes hold card
// numbers, IBANs, codes, passwords or PGP/PEM key blocks; none of that is ever needed to remember something. Ids pass:
// a photo or message ID alone is not evidence of a credential.

const KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const CARD = /\b(?:\d[ -]?){13,19}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
// Source labels, never an inventory of matches. Require a value or assignment for ambiguous prose.
const CREDENTIAL =
  /(?:\b|_)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|recovery[_-]?key|password|passwd|passphrase|recovery[_-]?phrase|seed[_-]?phrase)\b["']?[\t\p{Zs}]*[:=]|\b(?:private key|passphrase|wifi key|wi-fi key|clé wi-?fi|mot de passe|mnemonic phrase|digicode|(?:door|gate|entry|access|building|wi-?fi) code|safe combination|code (?:d['’]accès|de la porte|du coffre|wi-?fi))\b[\t\p{Zs}]*(?:[:=]|(?:(?:is|est)[\t\p{Zs}]+)?[*#]?\d)|\b(?:wi-?fi key|passphrase|private key|mnemonic phrase)[\t\p{Zs}]+(?:is|est)\b/iu;
const VERIFICATION =
  /\b(?:(?:verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code de (?:vérification|confirmation|sécurité)|otp|2fa code)\b/i;
const CODE_LINE = /^[\t\p{Zs}]*(?:\d[\t\p{Zs}-]?){4,8}[\t\p{Zs}]*$/gmu;
const WIFI_QR =
  /\bWIFI:(?=(?:[TSHP]:))(?:\\[^\r\n]|[^\\;\r\n]|;(?!;))*(?:;;|$)/gim;
export const SECRET_LINE =
  /^.*\b(?:password|passwd|mot de passe|mdp|pin|cvv|cvc|code secret|otp|passcode|api[ _-]?key|token|seed phrase|recovery (?:key|phrase))\b.*$/gim;
const SECRET_LABEL_NEXT_LINE =
  /^[^\r\n]*\b(?:password|passwd|mot de passe|mdp|pin|cvv|cvc|code secret|otp|passcode|api[ _-]?key|token|seed phrase|recovery (?:key|phrase))\b[^\r\n]*:[\t\p{Zs}]*\r?\n[\t\p{Zs}]*\S[^\r\n]*$/gimu;
const PREFIXED_SECRET =
  /(?<![A-Za-z0-9_-])(?:[rs]k_(?:live|test)_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{36}|ops_[A-Za-z0-9_-]{40,}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|sk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}\b|AKIA[0-9A-Z]{16}\b|xox[baprs]-[A-Za-z0-9-]{20,}\b)|\b[Bb]earer[ \t]+[A-Za-z0-9._~+/=-]{16,}|https?:\/\/[^/\s:@]+:[^/\s@]+@/g;
/** What stands for a line removed as a secret. */
export const SECRET_LINE_REMOVED = "[line removed: looked like a secret]";

const PHRASE = /(?:\b|_)(?:seed|recovery|mnemonic)[ _-]phrase\b/i;
const WORD_LIST = /^[a-z]+(?:[ \t]+[a-z]+){2,}$/;
const CODE_DIGITS = /\d{2}|\d[\t\p{Zs}-]\d/u;
const BARE_ASSIGNMENT = /[:=][\t\p{Zs}]*\r?$/u;

function redactCredentials(text: string) {
  const hasCode = VERIFICATION.test(text);
  if (!hasCode && !CREDENTIAL.test(text) && !PHRASE.test(text)) return text;
  const lines = (
    hasCode ? text.replace(CODE_LINE, SECRET_LINE_REMOVED) : text
  ).split("\n");
  let next = false;
  let phrase = false;
  for (const [i, line] of lines.entries()) {
    phrase =
      PHRASE.test(line) ||
      (phrase && ((next && line.trim() !== "") || WORD_LIST.test(line.trim())));
    const label: boolean =
      phrase ||
      CREDENTIAL.test(line) ||
      (hasCode &&
        VERIFICATION.test(line) &&
        (CODE_DIGITS.test(line) || BARE_ASSIGNMENT.test(line)));
    const hide = label || (next && line.trim() !== "");
    next = label && BARE_ASSIGNMENT.test(line);
    if (!hide) {
      continue;
    }
    lines[i] = SECRET_LINE_REMOVED;
  }
  return lines.join("\n");
}

export function redact(text: string): string {
  const blocks = text
    .replace(KEY_BLOCK, "[key block removed]")
    .replace(WIFI_QR, "[secret removed]");
  return redactCredentials(blocks)
    .replace(SECRET_LABEL_NEXT_LINE, SECRET_LINE_REMOVED)
    .replace(SECRET_LINE, SECRET_LINE_REMOVED)
    .replace(PREFIXED_SECRET, "[secret removed]")
    .replace(IBAN, "[IBAN removed]")
    .replace(CARD, (m) => (digitsOf(m).length >= 13 ? "[number removed]" : m));
}

/** Whether an IBAN's characters (no spaces) pass its mod-97 check (ISO 13616). */
const isValidIban = (iban: string) =>
  BigInt(
    `${iban.slice(4)}${iban.slice(0, 4)}`
      .split("")
      .map((c) => Number.parseInt(c, 36))
      .join("")
  ) %
    97n ===
  1n;

/**
 * The one IBAN a text holds, exactly as written (spaces kept), else none: two different ones, or none, give none. A
 * match `IBAN` over-reads (a word after it, "… 7034 BIC") is cut back, group by group, until its mod-97 check passes.
 * Only for the payee's account on his own payment card (`withPayeeAccountsOf`); every other read goes through `redact`.
 */
export function parseIban(text: string) {
  const found = new Map<string, string>();
  for (const m of text.match(IBAN) ?? []) {
    const groups = m.split(" ");
    for (let n = groups.length; n > 0; n -= 1) {
      const written = groups.slice(0, n).join(" ");
      const iban = written.replaceAll(" ", "");
      if (iban.length >= 15 && isValidIban(iban)) {
        found.set(iban, written);
        break;
      }
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

// Speech arrives before JSON encoding. Only replace bounded values here: PIN and token are ordinary words too.
const HIDDEN = "[secret removed]";
const SPOKEN_CODE =
  /\b(?:pin|otp|passcode|cvv|cvc|digicode|code secret|safe combination|(?:2fa|door|gate|entry|access|building|wi-?fi|verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code (?:d['’]accès|de la porte|du coffre|wi-?fi|de vérification|de confirmation|de sécurité))\b[\t\p{Zs}]*(?:(?:is|est)\b[\t\p{Zs}]*)?(?:[:=][\t\p{Zs}]*)?/iu;
const CODE_VALUE = /[*#]?\d(?:[\t\p{Zs}-]?\d)*[*#]?/u;
const INLINE_CODE = new RegExp(
  `(${SPOKEN_CODE.source})${CODE_VALUE.source}`,
  "giu"
);
const LEADING_CODE = new RegExp(`^(\\s*)${CODE_VALUE.source}`, "u");
const CODE_PROMPT = new RegExp(`${SPOKEN_CODE.source}$`, "iu");
const SPOKEN_PASSWORD =
  /(?:\b|_)(?:password|passwd|passphrase|mot de passe|mdp|(?:seed|recovery|mnemonic)[ _-]phrase|private[ _-]key|recovery[ _-]key|api[ _-]?key|token|client[ _-]?secret|secret[ _-]?key|wi-?fi key)\b["']?[\t\p{Zs}]*(?:[:=]|(?:is|est)\b(?:[\t\p{Zs}]*[:=])?)[\t\p{Zs}]*/iu;
const CARD_LABEL =
  /\b(?:card|carte|iban)(?: number)?[\t\p{Zs}]*(?:is|est|[:=])?[\t\p{Zs}]*$/iu;

function isCard(value: string) {
  // Luhn distinguishes likely cards from long order numbers in otherwise unlabelled speech.
  const digits = digitsOf(value);
  let sum = 0;
  for (const [i, digit] of digits.split("").toReversed().entries()) {
    const n = Number(digit) * (i % 2 === 0 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

function spokenNumbersOf(text: string) {
  return text
    .replace(IBAN, (match: string, offset: number) => {
      const account = parseIban(match);
      if (account !== undefined) return HIDDEN + match.slice(account.length);
      return CARD_LABEL.test(text.slice(0, offset)) ? HIDDEN : match;
    })
    .replace(CARD, (match: string, offset: number, input: string) => {
      const digits = match.trimEnd();
      return isCard(digits) || CARD_LABEL.test(input.slice(0, offset))
        ? HIDDEN + match.slice(digits.length)
        : match;
    });
}

/** One plain speech field. For a sequence, pass the whole authorized sequence before taking windows. */
export function redactSpokenSecrets(text: string): string {
  return redactSpokenTurns([text])[0] ?? "";
}

const END_KEY = /-----END [A-Z0-9 ]+-----/;

/** Pass authorized turns in order before windowing. Each output keeps its original index, including silence. */
export function redactSpokenTurns(texts: readonly string[]): string[] {
  let inKey = false;
  let pending: "code" | "password" | "phrase" | undefined;
  let continuingPhrase = false;

  function protectLine(raw: string): string {
    if (!raw.trim()) return raw;
    let line = raw;
    if (inKey) {
      const end = END_KEY.exec(line);
      if (!end) return HIDDEN;
      line = HIDDEN + line.slice(end.index + end[0].length);
      inKey = false;
    }
    line = line.replace(KEY_BLOCK, (block) => {
      inKey = !END_KEY.test(block);
      return HIDDEN;
    });
    if (pending === "code") line = line.replace(LEADING_CODE, `$1${HIDDEN}`);
    const hide =
      pending === "password" ||
      pending === "phrase" ||
      (continuingPhrase && WORD_LIST.test(line.trim()));
    continuingPhrase = pending === "phrase" || (continuingPhrase && hide);
    pending = undefined;
    if (hide) return HIDDEN;

    const assignment = SPOKEN_PASSWORD.exec(line);
    if (assignment) {
      const start = assignment.index + assignment[0].length;
      const phrase = PHRASE.test(assignment[0]);
      if (line.slice(start).trim()) {
        continuingPhrase = phrase;
        line = line.slice(0, start) + HIDDEN;
      } else {
        pending = phrase ? "phrase" : "password";
      }
    } else if (CODE_PROMPT.test(line.trimEnd())) {
      pending = "code";
    }
    return spokenNumbersOf(
      line
        .replace(WIFI_QR, HIDDEN)
        .replace(PREFIXED_SECRET, HIDDEN)
        .replace(INLINE_CODE, `$1${HIDDEN}`)
    );
  }
  return texts.map((text) => text.split("\n").map(protectLine).join("\n"));
}

// These complete utterances have no open slot for an opaque value before or after a label.
const PIN_REQUEST =
  /^(?:(?:can|could|would) you )?(?:please )?pin (?:a|the|this|that) (?:map|message|post|chat|location|note)(?: for me)?(?: please)?[.!?]?$/i;
const TRANSIT_TOKEN =
  /^(?:the|this|that) (?:bus|train|subway|metro|tram|turnstile) (?:uses|takes|accepts) a token[.!?]?$/i;
const TOKEN_BUDGET =
  /^(?:(?:the|my|our|your) )?token budget(?: is (?:low|high|tight|limited|exhausted))?[.!?]?$/i;

/** Memory and its quote checks keep stricter masking than freeform speech. Never undo a cross-turn mask. */
export function redactVoiceMemoryTurns(texts: readonly string[]): string[] {
  return redactSpokenTurns(texts).map((text, i) => {
    if (text === texts[i] && /\b(?:pin|token)\b/i.test(text)) {
      const phrase = text.replaceAll(/[ \t]+/g, " ").replaceAll(/^ | $/g, "");
      if (
        PIN_REQUEST.test(phrase) ||
        TRANSIT_TOKEN.test(phrase) ||
        TOKEN_BUDGET.test(phrase)
      ) {
        return text;
      }
    }
    return redact(text);
  });
}
