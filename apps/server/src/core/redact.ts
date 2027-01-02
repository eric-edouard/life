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
  /(?<![\p{L}\p{N}])(?:passwords?|passwd|pwd|passcode|passphrase|mots? de passe|mdp|(?:seed|recovery|mnemonic)[ _-]phrase|phrase (?:de (?:récupération|secours)|secrète)|private[ _-]?key|recovery[ _-]?key|api[ _-]?key|(?:(?:access|auth|refresh)[ _-]?)?token|client[ _-]?secret|secret[ _-]?key|wi-?fi key|clé wi-?fi)(?![\p{L}\p{N}])/iu;
const CODE =
  /(?<![\p{L}\p{N}])(?:pin(?: code)?|otp|passcode|cvv|cvc|(?:one[ -]time|temporary) password|mot de passe (?:unique|temporaire|provisoire)|digicode|code secret|safe combination|(?:2fa|door|gate|entry|access|building|wi-?fi|verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code (?:d['’]accès|de la porte|du coffre|wi-?fi|de vérification|de confirmation|de sécurité))(?![\p{L}\p{N}])/iu;
const VERIFICATION =
  /\b(?:(?:verification|confirmation|security|login|sign[ -]in|one[ -]time|authentication) code|code de (?:vérification|confirmation|sécurité)|otp|2fa code)\b/i;
const PHRASE =
  /(?:\b|_)(?:seed|recovery|mnemonic)[ _-]phrase\b|\bphrase (?:de (?:récupération|secours)|secrète)(?!\p{L})/iu;
/** A line that is a recovery phrase's heading and nothing else, its words on the lines after it. */
const PHRASE_HEADING = new RegExp(
  `^[^\\p{L}]*(?:(?:my|your|the|our|wallet|backup|ma|votre|la)[ \\t]+){0,2}(?:${PHRASE.source})(?:[ \\t]*\\([^()]{0,40}\\)|[ \\t]+(?:for|of|du|de|pour)[ \\t][^.!?,]{0,40})?[^\\p{L}]*$`,
  "iu"
);
/** A line of a recovery phrase: nothing but its words, each 3 to 8 letters, numbered or not. */
const PHRASE_LINE =
  /^(?:\d{1,2}[.):]?[ \t]*)?\p{L}{3,8}(?:[ \t,]+(?:\d{1,2}[.):]?[ \t]*)?\p{L}{3,8})*$/u;
const WORD_LIST = /^[a-z]+(?:[ \t]+[a-z]+){2,}$/;
/** Twelve words or more with none of a sentence's short words or punctuation, in a text that names a recovery phrase. */
const PHRASE_WORDS =
  /(?<![\p{L}\p{N}])(?:\p{L}{3,8}[ \t,]+){11,}\p{L}{3,8}(?![\p{L}\p{N}])/gu;
const CODE_LINE = /^[\t\p{Zs}]*(?:\d[\t\p{Zs}-]?){4,8}[\t\p{Zs}]*\r?$/u;
const BARE_ASSIGNMENT = /[:=：][\t\p{Zs}]*\r?$/u;

/** What a label is of, before its value: "password for the Wi-Fi", "mot de passe du site", "password (guests)". */
const LABEL_OF =
  /(?:[\t\p{Zs}]*\([^()\r\n]{0,30}\)|[\t\p{Zs}]+(?:for|of|to|on|here|below|du|de|des|d['’]|pour|sur|provisoire|temporaire|actuel|wi-?fi|code|value)(?![\p{L}\p{N}])[^:=：.,!?\r\n]{0,40}?)?/u;
// "was reset to" gives a value, "was reset" none.
const ASSIGNED =
  /(?:[\t\p{Zs}]+(?:\p{L}+[\t\p{Zs}]+){0,3}?(?:(?:re)?set|changed|updated|switched|changée?|modifiée?|réinitialisée?)[\t\p{Zs}]+(?:to|en|à)(?!\p{L})[\t\p{Zs}]*[:=：]?|["']?[\t\p{Zs}]*(?:[:=：]|(?:is|was|est|était|c['’]est)(?![\p{L}\p{N}])(?:[\t\p{Zs}]*[:=：])?))[\t\p{Zs}]*/u;
/** A label with its assignment, then the value up to the end of its sentence. */
const PASSWORD_VALUE = new RegExp(
  `(${PASSWORD.source}${LABEL_OF.source}${ASSIGNED.source})((?:(?!\\.(?:[\\t\\p{Zs}]|\\r?$))[^\\r])*)`,
  "giu"
);
/** The same said of who changes it: "I changed the password to tulip", "mets le mot de passe à tulipe". */
const PASSWORD_CHANGED_TO = new RegExp(
  `((?<![\\p{L}\\p{N}])(?:(?:re)?set|changed?|updated?|switch(?:ed)?|changez?|changé|modifiez?|modifié|mets|mettez|mis|réinitialisé)[\\t\\p{Zs}]+(?:[\\p{L}\\p{N}'’-]+[\\t\\p{Zs}]+){0,4}?${PASSWORD.source}[\\t\\p{Zs}]+(?:[\\p{L}\\p{N}'’-]+[\\t\\p{Zs}]+){0,3}?(?:to|en|à)[\\t\\p{Zs}]+)((?:(?!\\.(?:[\\t\\p{Zs}]|\\r?$))[^\\r])+)`,
  "giu"
);
/** Why or how it is changed: "reset your password to continue", "modifiez votre mot de passe en ligne". */
const WHY_OR_HOW =
  /^(?:expire|change|continue|proceed|access|keep|protect|secure|help|log|sign|get|regain|restore|recover|start|finish|complete|avoid|prevent|unlock|activate|use|stay|be|make|ensure|view|see|receive|something|anything|quelques|ligne|cas|moins|tout|toute|\p{Ll}{3,}ant)(?=[,;:.!?)…]?(?:\s|$))/u;
/** A code can be a word too, when its label assigns it: "Door code: tulip". "PIN:" alone is too ordinary a word. */
const CODE_WORD = new RegExp(
  `((?!pin)${CODE.source}${ASSIGNED.source})((?:(?!\\.(?:[\\t\\p{Zs}]|\\r?$))[^\\r])+)`,
  "giu"
);

// What an ordinary sentence says where a label's value would stand, told by how it goes on and not by its first word alone:
// "is correct" and "is correct for now", never "is correct horse battery staple". Anything else is taken for the value,
// so what no list knows stays hidden. shortcut: "is my blue house", in small letters, reads as a sentence and shows.
/** A plain word, with one mark after it at most: never "My-Blue-House" nor "Hidden!!". */
const PLAIN_END = String.raw`(?=[,;:.!?)…]?(?:\s|$))`;
/** A word that only holds a sentence together, or says where: what a passphrase is not made of. */
const JOINS = String.raw`(?:the|a|an|my|your|our|his|her|their|its|i|you|we|he|she|they|it|this|that|these|and|or|but|so|if|as|than|because|when|since|until|after|before|in|on|at|to|for|from|by|with|of|is|was|are|will|not|too|very|again|now|still|yet|already|anymore|here|there|below|above|today|tomorrow|yesterday|soon|everywhere|under|date|note|mail|email|le|la|les|l['’]\S+|un|une|mon|ma|ton|ta|son|sa|votre|notre|ce|cette|ça|je|j['’]\S+|tu|il|elle|on|nous|vous|et|ou|mais|donc|si|comme|que|qu['’]\S+|car|quand|depuis|jusqu['’]\S+|dans|sur|pour|par|avec|de|du|des|d['’]\S+|en|au|aux|est|pas|trop|très|encore|maintenant|déjà|ici|ci-dessous|ci-dessus|là|hier|demain|aujourd['’]hui|bientôt|partout|\d+\s+(?:min|sec|hour|day|week|heure|jour|semaine)\p{Ll}*)(?![\p{L}\p{N}-])`;
/** After a verb, whatever follows: "is not tulip-shaped", "is too short". */
const QUALIFIES = new RegExp(
  `^(?:not|no|never|about|being|going|more|less|too|very|so|pas|plus|moins|ne|trop|très|bien|case sensitive|sensible à)${PLAIN_END}`,
  "u"
);
/** After a verb: a state, in small letters, that ends there or that the sentence goes on from. */
const IS_IN_STATE = new RegExp(
  `^(?:there|here|out|used|unique|disponible|valable|noté|easy|hard|simple|fine|ok|okay|good|ready|done|set|somewhere|attached|written|below|above|required|needed|wrong|incorrect|correct|invalid|valid|expired|expiring|due|reset|changed|updated|saved|stored|safe|secure|weak|strong|long|short|different|missing|empty|working|available|optional|revoked|encrypted|locked|blocked|disabled|enabled|shared|protected|hidden|lost|forgotten|broken|là|ici|facile|difficile|requis|obligatoire|nécessaire|erroné|incorrecte?|faux|bon|même|expiré|changé|modifié|réinitialisé|enregistré|bloqué|révoqué|désactivé|faible|fort|court|différent|oublié|invalide|valide|now|still|always|also|only|maintenant|toujours|encore)(?:[,;:.!?)…]?\\s*$|[,;:.!?)…]\\s|\\s+${JOINS})`,
  "u"
);
/** A state no list names, with the sentence going on after it: "is trying to sign in", "was rotated this morning". */
const STATE = new RegExp(
  `^(?:\\p{Ll}{2,}(?:ed|ing)|\\p{Ll}{2,}ée?)\\s+${JOINS}`,
  "u"
);
/** Where it is: "in the note", "sur le frigo", "sent by SMS". */
const IS_ELSEWHERE = new RegExp(
  `^(?:in|on|at|under|for|from|with|to|by|sent|what|same|ask|dans|sur|pour|avec|chez|envoyé|même|celui|celle|à|demande|demandez)${PLAIN_END}`,
  "iu"
);
/** What to do about it, once the sentence goes on: "open the app", "cliquez ici", never "Open Sesame". */
const SAYS_WHAT_TO_DO = new RegExp(
  `^(?:click|tap|use|see|open|enter|choose|create|please|cliquez|clique|utilisez|utilise|voir|saisissez|entrez)\\s+(?:\\p{Ll}+\\s+){0,2}?${JOINS}`,
  "iu"
);
const DETERMINER = new RegExp(
  `^(?:a|an|the|your|my|our|his|her|their|le|la|les|un|une|ton|ta|votre|notre|son|sa|mon|ma)${PLAIN_END}`,
  "iu"
);
/** A name or a title, as a passphrase often is: "My Blue House", "The Lord of the Rings", "Le Seigneur des Anneaux". */
const TITLE =
  /^(?:\p{Lu}\S*|(?:a|an|the|your|my|our|le|la|les|un|une|ton|ta|votre|mon|ma)\s+(?=\p{Lu}))(?:\s*(?:\p{Lu}\S*|\p{N}\S*|&|of|the|a|an|and|in|on|at|to|for|from|with|my|your|de|du|des|la|le|les|et|en|au|aux|à|sur|dans)(?=\s|$))*$/u;
const ADVERB =
  /^(?:now|still|always|also|only|just|probably|actually|maintenant|toujours|encore|aussi|sûrement)\s+/iu;
const LINK_START = /^https?:\/\//i;

/** Whether what follows a label and its assignment is the rest of a sentence, not the label's value. */
function saysNoValue(label: string, value: string) {
  if (LINK_START.test(value)) return true;
  // "is now tulip" gives a value, "is now working" none.
  const said = value.replace(ADVERB, "");
  if (said !== value && said.trim()) return saysNoValue(label, said);
  const clause = (value.split(/[,;:!?(…]/u)[0] ?? "").trim();
  const count = clause.split(/\s+/).length;
  if (count > 1 && TITLE.test(clause)) return false;
  if (/\s(?:to|en|à)\s+$/iu.test(label) && WHY_OR_HOW.test(value)) return true;
  const isColon = /[:=：][\t\p{Zs}]*$/u.test(label);
  if (!isColon && [QUALIFIES, IS_IN_STATE, STATE].some((r) => r.test(value)))
    return true;
  return (
    SAYS_WHAT_TO_DO.test(value) ||
    (count > 1 && IS_ELSEWHERE.test(value)) ||
    // After a colon a few words are the value, whatever they open with ("my blue house").
    (count > (isColon ? 4 : 1) && DETERMINER.test(value))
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
  `(${CODE.source}[\\t\\p{Zs}]*(?:(?:is|was|est|était|c['’]est)(?![\\p{L}\\p{N}])[\\t\\p{Zs}]*)?(?:[:=：—–-][\\t\\p{Zs}]*)?)(?:${MIXED_CODE.source}|${CODE_VALUE.source}|${SPOKEN_DIGITS.source})`,
  "giu"
);
/** A code right before the label that says what it is: "ABcd42 is your login code", "4821, c'est le digicode". */
const CODE_BEFORE = new RegExp(
  `(?<![\\p{L}\\p{N}.,:/-])(${MIXED_CODE.source}|\\d(?:[- ]?\\d){2,7}|[a-z]{5,8})(?=[\\t\\p{Zs},]*(?:is|was|as|est|était|c['’]est|comme|[:=–-])[\\t\\p{Zs}]+(?:(?:your|the|my|our|a|votre|le|la|un|mon|ton)[\\t\\p{Zs}]+(?:[\\p{L}\\p{N}'’-]+[\\t\\p{Zs}]+){0,4}?|(?:[\\p{L}\\p{N}'’-]+[\\t\\p{Zs}]+){0,2}?)${CODE.source})`,
  "giu"
);
/** Digits right after a password's label, no assignment: "mdp 48213", "password was reset to 482 913". */
const INLINE_DIGITS = new RegExp(
  `(${PASSWORD.source}[\\t\\p{Zs}]+(?:[^.!?\\r\\n]{0,20}(?:set|changed) to[\\t\\p{Zs}]+)?)\\d(?:[- ]?\\d){3,}(?![\\p{L}\\p{N}])`,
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
/** Digits with a capital after a letter: "ABcd42", never "Sam42" or "1Password". */
const INNER_CAPITAL_CODE =
  /(?<![\p{L}\p{N}-])(?=[A-Za-z]*\d)(?=[A-Za-z\d]*[a-z])(?=[A-Za-z\d]*[A-Za-z][A-Z])[A-Za-z\d]{5,10}(?![\p{L}\p{N}-])/gu;
/** Small letters then digits, or the reverse: "abcd42", "42abcd", never "Sam42" or "15minutes". */
const SMALL_LETTER_CODE =
  /(?<![\p{L}\p{N}-])(?=[a-z\d]{6,10}(?![\p{L}\p{N}-]))(?:[a-z]+\d{2,}|\d{2,}(?!min|sec|hour|day|week|month|year|euro|jour|heure|mois|px)[a-z]+)/gu;
/** A link whole, else a word between spaces, quotes, markup and assignments. */
const LINK_OR_WORD = /https?:\/\/[^\s"'<>]+|[^\s"'“”«»<>()[\],;:=&/|%?]+/gi;

const LINK_KEY =
  /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}|(?<=(?:token|key|code|secret)=)(?!\[)[^&#\s]{6,}/i;

/** The codes of a line that names one, wherever they stand in it ("4821 is the door code"). */
const codesHiddenOf = (line: string) =>
  line
    .replace(CAPITALS_CODE, HIDDEN)
    .replace(SWITCHING_CODE, HIDDEN)
    .replace(INNER_CAPITAL_CODE, HIDDEN)
    .replace(SMALL_LETTER_CODE, HIDDEN)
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

const isLuhn = (digits: string) => {
  let sum = 0;
  for (const [i, digit] of digits.split("").toReversed().entries()) {
    const n = Number(digit) * (i % 2 === 0 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
};

/** Whether some of a run's groups, however it is spaced, make an American Express (15 digits) or Diners (14) number. */
function hasShortCard(value: string) {
  const groups = value.split(/[ -]/);
  return groups.some((_, from) => {
    let digits = "";
    return groups.slice(from).some((group) => {
      digits += group;
      return /^(?:3[47]\d{13}|3[0689]\d{12})$/.test(digits) && isLuhn(digits);
    });
  });
}

/** Whether a run of digits holds a card number: written as one, or its check digit and first digit tell it from an id, a ticket or a time. */
function isCard(value: string) {
  if (/\d{4}([ -])\d{4}\1\d{4}\1\d{4}/.test(value)) return true;
  const digits = digitsOf(value);
  // The run can hold an expiry or a code beside the card's own digits.
  return (
    [digits, digits.slice(0, 16), digits.slice(-16)].some(
      (d) => /^[2-68]/.test(d) && isLuhn(d)
    ) || hasShortCard(value)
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

const startsWithCapital = (words: string) => /^[^\p{L}]*\p{Lu}/u.test(words);

const END_KEY = /-----END [A-Z0-9 ]+-----/;

/**
 * Hides the secret values of `texts` in order, a label's value on the next line or turn included; each keeps its index.
 * `isSpeech`: a code only beside its label (a turn is long, its numbers ordinary), and a label waits through silence.
 */
function hideSecrets(texts: readonly string[], isSpeech: boolean): string[] {
  let inKey = false;
  let pending: "code" | "heading" | "maybe" | "password" | "phrase" | undefined;
  let inPhrase = false;
  // A phrase's lines open alike: after one in small letters, a capital starts the next sentence.
  let isPhraseCapital = false;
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
      (before === "heading" && PHRASE_LINE.test(words)) ||
      (inPhrase &&
        (WORD_LIST.test(words) ||
          (PHRASE_LINE.test(words) &&
            (isPhraseCapital || !startsWithCapital(words))))) ||
      (hasCode &&
        (CODE_LINE.test(line) ||
          (!/\s/.test(words) && codesHiddenOf(words) === HIDDEN)));
    if (before === "phrase" || before === "heading")
      isPhraseCapital = startsWithCapital(words);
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
      .replace(CODE_BEFORE, (code) =>
        /\d/.test(code) || code === code.toUpperCase() ? HIDDEN : code
      )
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
          (saysNoValue(label, value) &&
            // No word of a recovery phrase is as short as "in" or "of".
            (!isPhrase || /(?:^|\s)\p{L}{1,2}\s/u.test(value)))
        )
          return all;
        inPhrase ||= isPhrase;
        return label + HIDDEN;
      });
    line = line.replace(
      PASSWORD_CHANGED_TO,
      (all, label: string, value: string) =>
        value.startsWith(HIDDEN) || saysNoValue(label, value)
          ? all
          : label + HIDDEN
    );
    line = line.replace(CODE_WORD, (all, label: string, value: string) =>
      // In speech only a code in capitals: a turn goes on after "the door code is".
      (isSpeech && !/^[A-Z]{4,8}(?![\p{L}\p{N}])/u.test(value)) ||
      !value.trim() ||
      value.startsWith(HIDDEN) ||
      saysNoValue(label, value)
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
