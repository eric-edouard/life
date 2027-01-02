import { digitsOf } from "./phone-digits";

// Hides secret values in source text and speech before any model sees them: card numbers, IBANs, codes, passwords and
// key blocks. Only the value goes, never the sentence around it: a word like "password" or "PIN" alone hides nothing.
// The owner's own apps show his messages as they are (`withOwnChatWords`, Messaging). Ids pass.

const KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const CARD = /\b(?:\d[ -]?){13,19}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const WIFI_QR =
  /\bWIFI:(?=(?:[TSHP]:))(?:\\[^\r\n]|[^\\;\r\n]|;(?!;))*(?:;;|$)/gim;
const PREFIXED_SECRET =
  /(?<![A-Za-z0-9_-])(?:[rs]k_(?:live|test)_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{36}|ops_[A-Za-z0-9_-]{40,}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|sk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}\b|AKIA[0-9A-Z]{16}\b|xox[baprs]-[A-Za-z0-9-]{20,}\b)|\b[Bb]earer[ \t]+[A-Za-z0-9._~+/=-]{16,}|https?:\/\/[^/\s:@]+:[^/\s@]+@/g;
const HIDDEN = "[secret removed]";
/** What stands for a whole line whose secret can't be placed in it (a clip cut out of a masked turn). */
export const SECRET_LINE_REMOVED = "[line removed: looked like a secret]";
/** What `redact` leaves in place of a value, whole lines it removed before 2 Jan 2027 included. */
export const REMOVED_MARK =
  /\[(?:(?:secret|key block|IBAN|number) removed|line removed: looked like a secret)\]/;

const PASSWORD =
  /(?<![\p{L}\p{N}])(?:password|passwd|passcode|passphrase|mot de passe|mdp|(?:seed|recovery|mnemonic)[ _-]phrase|phrase (?:de (?:récupération|secours)|secrète)|private[ _-]?key|recovery[ _-]?key|api[ _-]?key|(?:(?:access|auth|refresh)[ _-]?)?token|client[ _-]?secret|secret[ _-]?key|wi-?fi key|clé wi-?fi)(?![\p{L}\p{N}])/iu;
const CODE =
  /(?<![\p{L}\p{N}])(?:pin|otp|passcode|cvv|cvc|digicode|code secret|safe combination|(?:2fa|door|gate|entry|access|building|wi-?fi|verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code (?:d['’]accès|de la porte|du coffre|wi-?fi|de vérification|de confirmation|de sécurité))(?![\p{L}\p{N}])/iu;
const VERIFICATION =
  /\b(?:(?:verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code de (?:vérification|confirmation|sécurité)|otp|2fa code)\b/i;
const PHRASE =
  /(?:\b|_)(?:seed|recovery|mnemonic)[ _-]phrase\b|\bphrase (?:de (?:récupération|secours)|secrète)(?!\p{L})/iu;
/** A line that is a recovery phrase's heading and nothing else, its words on the lines after it. */
const PHRASE_HEADING = new RegExp(
  `^[^\\p{L}]*(?:(?:my|your|the|our|wallet|backup|ma|votre|la)[ \\t]+){0,2}(?:${PHRASE.source})[^\\p{L}]*$`,
  "iu"
);
/** Words of a recovery phrase on a line: three or more, or one, numbered or not. */
const WORD_LIST =
  /^(?:\p{Ll}+(?:[ \t]+\p{Ll}+){2,}|(?:\d{1,2}[.):]?[ \t]*)?\p{Ll}{3,8})$/u;
/** Twelve words or more with none of a sentence's short words or punctuation, in a text that names a recovery phrase. */
const PHRASE_WORDS =
  /(?<![\p{L}\p{N}])(?:\p{Ll}{3,8}[ \t,]+){11,}\p{Ll}{3,8}(?![\p{L}\p{N}])/gu;
const CODE_LINE = /^[\t\p{Zs}]*(?:\d[\t\p{Zs}-]?){4,8}[\t\p{Zs}]*\r?$/u;
const BARE_ASSIGNMENT = /[:=：][\t\p{Zs}]*\r?$/u;

/** What a label is of, before its value: "password for the Wi-Fi", "mot de passe du site", "password (guests)". */
const LABEL_OF =
  /(?:[\t\p{Zs}]*\([^()\r\n]{0,30}\)|[\t\p{Zs}]+(?:for|of|to|on|here|below|du|de|des|d['’]|pour|sur|wi-?fi|code|value)(?![\p{L}\p{N}])[^:=：.,!?\r\n]{0,40}?)?/u;
const ASSIGNED =
  /["']?[\t\p{Zs}]*(?:[:=：]|(?:is|was|est|était|c['’]est)(?![\p{L}\p{N}])(?:[\t\p{Zs}]*[:=：])?)[\t\p{Zs}]*/u;
/** A label with its assignment, then the value up to the end of its sentence. */
const PASSWORD_VALUE = new RegExp(
  `(${PASSWORD.source}${LABEL_OF.source}${ASSIGNED.source})((?:(?!\\.(?:[\\t\\p{Zs}]|\\r?$))[^\\r])*)`,
  "giu"
);
/** A code can be a word too, when its label assigns it: "Door code: tulip". "PIN:" alone is too ordinary a word. */
const CODE_WORD = new RegExp(
  `((?!pin)${CODE.source}${ASSIGNED.source})((?:(?!\\.(?:[\\t\\p{Zs}]|\\r?$))[^\\r])+)`,
  "giu"
);

// What an ordinary sentence says where a label's value would stand: "your password is expired", "mot de passe : cliquez
// ici". Each word stands alone (never "My-Blue-House"), and any other is taken for the value, so one no list knows
// stays hidden. shortcut: a passphrase that opens with one of these words shows.
const SAYS_NO_VALUE =
  /^(?:(?:the|a|an|le|la|un|une)\s+)?(?:not|no|never|always|about|going|too|very|now|still|only|also|in|on|at|under|for|from|with|to|what|sent|by|being|required|needed|wrong|incorrect|correct|invalid|valid|expired|expiring|due|reset|changed|updated|saved|stored|safe|secure|weak|strong|different|same|missing|empty|working|available|optional|revoked|encrypted|locked|blocked|disabled|enabled|shared|protected|hidden|lost|forgotten|broken|click|tap|use|see|open|enter|choose|create|please|ask|pas|ne|trop|toujours|encore|dans|sur|pour|avec|bien|requis|obligatoire|nécessaire|erroné|faux|bon|même|expiré|changé|modifié|réinitialisé|enregistré|bloqué|révoqué|désactivé|faible|fort|différent|oublié|invalide|valide|cliquez|clique|utilisez|utilise|voir|saisissez|entrez|demande|demandez)(?=[,;:.!?)…]*(?:\s|$))/iu;
const LINK_START = /^https?:\/\//i;
/** A determiner opens a value as often as a sentence ("my blue house"): it takes a sentence's length to tell. */
const DETERMINED =
  /^(?:a|an|the|your|my|le|la|les|un|une|ton|ta|votre|mon|ma)(?:\s+\S+){4,}/iu;
/** A state no list names, with the sentence going on after it: "is trying to sign in", "was rotated this morning". */
const STATE =
  /^(?:\p{L}{2,}(?:ed|ing)|\p{L}{2,}ée?)\s+(?:to|in|on|at|by|for|from|with|and|or|but|so|the|this|that|again|since|until|par|depuis|dans|sur|pour|avec|et|ou|mais|car|ce|cette|hier|jusqu)(?![\p{L}\p{N}])/iu;

/** Whether what follows a label and its assignment is the rest of a sentence, not the label's value. */
function saysNoValue(label: string, value: string) {
  if (LINK_START.test(value)) return true;
  // One word after a colon is the value, whatever word it is.
  if (/[:=：][\t\p{Zs}]*$/u.test(label) && !/\S\s+\S/.test(value)) return false;
  return (
    SAYS_NO_VALUE.test(value) || DETERMINED.test(value) || STATE.test(value)
  );
}

const CODE_VALUE = /[*#]?\d(?:[\t\p{Zs}-]?\d)*[*#]?/u;
const SPOKEN_DIGITS =
  /(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|zéro|un|deux|trois|quatre|cinq|sept|huit|neuf)(?![\p{L}\p{N}])[\t\p{Zs},-]*){3,}/u;
/** A code of letters and digits: "aB7k92", "12ab34". */
const MIXED_CODE =
  /(?=[a-z-]*\d)(?=[\d-]*[a-z])[a-z\d][a-z\d-]{3,}(?![\p{L}\p{N}])/iu;
/** A code right after its label. */
const INLINE_CODE = new RegExp(
  `(${CODE.source}[\\t\\p{Zs}]*(?:(?:is|was|est|était|c['’]est)(?![\\p{L}\\p{N}])[\\t\\p{Zs}]*)?(?:[:=：][\\t\\p{Zs}]*)?)(?:${MIXED_CODE.source}|${CODE_VALUE.source}|${SPOKEN_DIGITS.source})`,
  "giu"
);
/** Digits right after a password's label, no assignment: "mdp 48213". */
const INLINE_DIGITS = new RegExp(
  `(${PASSWORD.source}[\\t\\p{Zs}]+)\\d{4,}(?![\\p{L}\\p{N}])`,
  "giu"
);
const LEADING_CODE = new RegExp(
  `^(\\s*)(?:${MIXED_CODE.source}|${CODE_VALUE.source})`,
  "iu"
);
const CODE_PROMPT = new RegExp(
  `${CODE.source}[\\t\\p{Zs}]*(?:(?:is|est)[\\t\\p{Zs}]*)?[:=：]?$`,
  "iu"
);
/** A number as written, the punctuation of a date, time, price or phone included, so `codesHiddenOf` tells a code from them. */
const WRITTEN_NUMBER = /\+?[*#]?\d(?:[\t\p{Zs}]?[-.,:/]?\d)*[*#]?/gu;
const NOT_A_CODE =
  /^\+|^\d{1,2}:\d{2}|^\d{4}-\d{2}-\d{2}$|^\d{1,2}[./-]\d{1,2}[./-](?:\d{2}){1,2}$|[.,]\d{1,2}$/;
const CAPITALS_CODE =
  /\b(?=[A-Z-]*\d)(?=[\d-]*[A-Z])[A-Z\d]{4,10}(?:-[A-Z\d]{2,6})?\b/g;
/** Letters and digits that change places twice, as in no word, size or hour: "12ab34", "aB7k92". */
const SWITCHING_CODE =
  /(?<![\p{L}\p{N}-])(?!\d{1,2}h\d{2}(?!\p{N}))(?=[a-z\d]{5,10}(?![\p{L}\p{N}-]))(?:\d+[a-z]+\d|[a-z]+\d+[a-z])[a-z\d]*/giu;
/** A link whole, else a word between spaces, quotes, markup and assignments. */
const LINK_OR_WORD = /https?:\/\/[^\s"'<>]+|[^\s"'“”«»<>()[\],;:=&/|%?]+/gi;

const LINK_KEY =
  /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}|(?<=(?:token|key|code|secret)=)(?!\[)[^&#\s]{6,}/i;

/** The codes of a line that names one, wherever they stand in it ("4821 is the door code"). */
const codesHiddenOf = (line: string) =>
  line
    .replace(CAPITALS_CODE, HIDDEN)
    .replace(SWITCHING_CODE, HIDDEN)
    .replace(WRITTEN_NUMBER, (n) => {
      const digits = digitsOf(n).length;
      return digits < 3 || digits > 8 || NOT_A_CODE.test(n) ? n : HIDDEN;
    });

/** A word made like a password or a key: letters with digits or symbols among them, never an address, a file, a date, a version, a colour or an amount. */
const isMadeLikeSecret = (word: string) =>
  word.length >= 6 &&
  /[a-z]/i.test(word) &&
  /\d|[a-z][!#$%&*+=^@]+[a-z]/i.test(word) &&
  !/^@|@[\w-]+\.|\.[a-z]{2,4}$|^\d{4}-\d{2}|^v?[\d.,h€$-]+[a-z]{0,3}$|^#[\da-f]{3,8}$|^1password$/i.test(
    word
  );

/** A line that names a password, without what is made like one, a link's own key included. */
const madeSecretsHiddenOf = (line: string) =>
  line.replace(LINK_OR_WORD, (word) => {
    // A link is cut at its key: what follows can be the rest of it.
    if (/^https?:\/\//i.test(word)) {
      const key = word.search(LINK_KEY);
      return key < 0 ? word : word.slice(0, key) + HIDDEN;
    }
    const bare = word.replace(/[.!…]+$/, "");
    return isMadeLikeSecret(bare) ? HIDDEN + word.slice(bare.length) : word;
  });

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

const CARD_LABEL =
  /\b(?:card|carte|iban)(?: number)?[\t\p{Zs}]*(?:is|est|[:=])?[\t\p{Zs}]*$/iu;

/** An American Express (4-6-5) or Diners (4-6-4) number, spaced as on the card or not at all, whatever stands beside it. */
const SHORT_CARD =
  /(?<!\d)(?:3[47]\d{2}([ -]?)\d{6}\1\d{5}|3[0689]\d{2}([ -]?)\d{6}\2\d{4})(?!\d)/g;

const isLuhn = (digits: string) => {
  let sum = 0;
  for (const [i, digit] of digits.split("").toReversed().entries()) {
    const n = Number(digit) * (i % 2 === 0 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
};

/** Whether a run of digits holds a card number: written as one, or its check digit and first digit tell it from an id, a ticket or a time. */
function isCard(value: string) {
  if (/\d{4}([ -])\d{4}\1\d{4}\1\d{4}/.test(value)) return true;
  const digits = digitsOf(value);
  // The run can hold an expiry or a code beside the card's own digits.
  return (
    [digits, digits.slice(0, 16), digits.slice(-16)].some(
      (d) => /^[2-68]/.test(d) && isLuhn(d)
    ) || (value.match(SHORT_CARD) ?? []).some((d) => isLuhn(digitsOf(d)))
  );
}

/** Card numbers and IBANs, checked or named as one, replaced by `card` and `iban`. */
const accountsHiddenOf = (text: string, card: string, iban: string) =>
  text
    .replace(IBAN, (match: string, offset: number) => {
      const account = parseIban(match);
      if (account !== undefined) return iban + match.slice(account.length);
      return CARD_LABEL.test(text.slice(0, offset)) ? iban : match;
    })
    .replace(CARD, (match: string, offset: number, input: string) => {
      const digits = match.trimEnd();
      return isCard(digits) || CARD_LABEL.test(input.slice(0, offset))
        ? card + match.slice(digits.length)
        : match;
    });

const END_KEY = /-----END [A-Z0-9 ]+-----/;

/**
 * Hides the secret values of `texts` in order, a label's value on the next line or turn included; each keeps its index.
 * `isSpeech`: a code only beside its label (a turn is long, its numbers ordinary), and a label waits through silence.
 */
function hideSecrets(texts: readonly string[], isSpeech: boolean): string[] {
  let inKey = false;
  let pending: "code" | "heading" | "maybe" | "password" | "phrase" | undefined;
  let inPhrase = false;
  const hasCode = !isSpeech && texts.some((t) => VERIFICATION.test(t));
  const hasPhrase = texts.some((t) => PHRASE.test(t));

  function protectLine(raw: string): string {
    if (!raw.trim()) {
      // A mail sets its code apart with an empty line, a note its recovery phrase; a paragraph after any other label is a new one.
      if (!isSpeech && pending !== "code" && pending !== "heading")
        pending = undefined;
      return raw;
    }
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
    const before = pending;
    pending = undefined;
    const words = line.trim();
    const isLink = /^https?:\/\/\S+$/i.test(words);
    const isValue =
      before === "phrase" ||
      (before === "password" && !isLink) ||
      ((before === "maybe" || (before === "code" && !isSpeech)) &&
        !isLink &&
        !/\s/.test(words)) ||
      ((inPhrase || before === "heading") && WORD_LIST.test(words)) ||
      (hasCode && CODE_LINE.test(line));
    inPhrase =
      before === "phrase" || ((inPhrase || before === "heading") && isValue);
    if (isValue) return HIDDEN;
    if (before === "code")
      line = isSpeech
        ? line.replace(LEADING_CODE, `$1${HIDDEN}`)
        : codesHiddenOf(line);

    if (hasPhrase) line = line.replace(PHRASE_WORDS, HIDDEN);
    line = line
      .replace(WIFI_QR, HIDDEN)
      .replace(PREFIXED_SECRET, HIDDEN)
      .replace(INLINE_CODE, `$1${HIDDEN}`)
      .replace(INLINE_DIGITS, `$1${HIDDEN}`)
      .replace(PASSWORD_VALUE, (all, label: string, value: string) => {
        const isPhrase = PHRASE.test(label);
        if (!value.trim()) {
          pending = isPhrase ? "phrase" : "password";
          return all;
        }
        if (
          value.startsWith(HIDDEN) ||
          (!isPhrase && saysNoValue(label, value))
        )
          return all;
        inPhrase ||= isPhrase;
        return label + HIDDEN;
      });
    if (!isSpeech)
      line = line.replace(CODE_WORD, (all, label: string, value: string) =>
        !value.trim() || value.startsWith(HIDDEN) || saysNoValue(label, value)
          ? all
          : label + HIDDEN
      );
    if (PHRASE_HEADING.test(line.trim())) pending ??= "heading";
    const isNamed = PASSWORD.test(line);
    if (isNamed || before === "password" || before === "maybe")
      line = madeSecretsHiddenOf(line);
    if (!isSpeech && CODE.test(line)) line = codesHiddenOf(line);
    if (isSpeech) {
      if (CODE_PROMPT.test(line.trimEnd())) pending ??= "code";
    } else if (BARE_ASSIGNMENT.test(line)) {
      if (CODE.test(line)) pending ??= "code";
      else if (isNamed) pending ??= "maybe";
    }
    return isSpeech ? accountsHiddenOf(line, HIDDEN, HIDDEN) : line;
  }
  return texts.map((text) => text.split("\n").map(protectLine).join("\n"));
}

/** A source text (a message, a mail, a note) as a model may read it: its secret values hidden, its words kept. */
export const redact = (text: string): string =>
  accountsHiddenOf(
    hideSecrets([text.replace(KEY_BLOCK, "[key block removed]")], false).join(
      ""
    ),
    "[number removed]",
    "[IBAN removed]"
  );

/** Pass authorized turns in order before windowing. Each output keeps its original index, including silence. */
export const redactSpokenTurns = (texts: readonly string[]): string[] =>
  hideSecrets(texts, true);

/** One plain speech field. For a sequence, pass the whole authorized sequence before taking windows. */
export const redactSpokenSecrets = (text: string): string =>
  redactSpokenTurns([text]).join("");

/** Turns as memory and its quote checks read them: a label's value carried across turns, then each turn as source text. */
export const redactVoiceMemoryTurns = (texts: readonly string[]): string[] =>
  redactSpokenTurns(texts).map(redact);
