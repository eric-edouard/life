// The street addresses written in a message, each exactly as written (glossary, "message address"): the apps underline
// that text and open it in a maps app. Apple's own detector reads few languages and Android's varies by phone, so what
// all three show comes from here: a street word of the language beside a house number. Pure, at read, nothing stored.

const MOST_CHARS = 4000;
/** A listing runs over many lines; one endless line is made to be slow, and no address stands in it. */
const ENDLESS_LINE = /[^\n]{1000}/u;
/** A word as patterns take it: small, Capitalized and ALL CAPS, since patterns tell a name by its capital. */
const cased = (words: string) =>
  words
    .split(" ")
    .flatMap((w) => [
      w,
      w.charAt(0).toUpperCase() + w.slice(1),
      w.toUpperCase(),
    ])
    .map((w) => w.replaceAll(".", String.raw`\.`))
    .toSorted((a, b) => b.length - a.length)
    .join("|");

const START = String.raw`(?<![\p{L}\p{M}\p{N}/.,:-])`;
const ADDRESS_DIGIT = "[0-9٠-٩]";
/** A house number: 12, 12 bis, 4B, 99/1, 10-12; never a time, a price or a decimal. */
const HOUSE = String.raw`${ADDRESS_DIGIT}{1,5}(?:[/-]${ADDRESS_DIGIT}{1,5}){0,2}(?:\s?(?:bis|ter|quater)|[a-dA-D])?(?![\p{L}\p{N}€$£฿%:/]|[.,]${ADDRESS_DIGIT}|\s?[€$£฿%])`;
/** Between two words of one line. */
const SPACE = String.raw`[ \t\u00A0\u202F]`;
const GAP = `${SPACE}+`;
/** An abbreviation keeps its full stop ("St. Germain"); any other word's ends the sentence, and the address. */
const ABBREVIATED = String.raw`(?:(?:\p{Lu}\.-?)*\p{Lu}|St|Ste|Sta|Sto|Dr|Dra|Mgr|Gén|Gal|Gral|Mal|Cdt|Cap|Col|Eng|Prof|Pr|Av)\.`;
const CAPITAL = String.raw`(?:${ABBREVIATED}|(?:[dDlL]['’])?\p{Lu}[\p{L}\p{M}'’–-]{0,40})`;
const JOINING = String.raw`(?:de|du|des|la|le|les|el|los|las|del|della|dei|di|da|do|dos|das|van|von|der|den|the|of|et|y|e)`;
/** A street's name, on one line: its joining words and one word, then more only while capitalized, so a sentence going on stays out. */
const NAME = String.raw`(?:${JOINING}${GAP}){0,3}(?:${ABBREVIATED}|[\p{L}\p{M}'’–-]{1,40})(?:${GAP}(?:${JOINING}${GAP}){0,2}${CAPITAL}){0,5}`;
const PROPER_NAME = String.raw`(?:${JOINING}${GAP}){0,3}${CAPITAL}(?:${GAP}(?:${JOINING}${GAP}){0,2}${CAPITAL}){0,5}`;

const MONTH = cased(
  "janvier février mars avril mai juin juillet août septembre octobre novembre décembre gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre enero febrero abril mayo junio julio septiembre octubre noviembre diciembre janeiro fevereiro março maio junho julho setembro outubro novembro dezembro"
);
/** A street named after a day: "du 8 Mai 1945", "25 Aprile", "2 de Mayo", "25 de Abril". */
const DAY = String.raw`(?:(?:du|del|dos|do|de)${GAP})?\d{1,2}(?:er|[º°])?${GAP}(?:de${GAP})?(?:${MONTH})(?!\p{L})(?:${GAP}(?:de${GAP})?(?:1[89]|20)\d{2}(?!\d))?`;

/** Street words that are little else: French, Spanish, Catalan, Portuguese, Italian, Romanian, Polish, Czech, Russian, Ukrainian, Greek, Hebrew, Arabic, Indonesian, Vietnamese, Thai in Latin letters. */
const STREET = cased(
  "rue avenue av. ave ave. boulevard bd bd. bld blvd blvd. chemin impasse allée allee allées quai faubourg calle carrer avenida avda avda. av paseo carretera ctra. rua travessa rodovia viale vicolo bulevardul ul. ulica aleja al. ulice улица ул. проспект переулок вулиця вул. οδός λεωφόρος רחוב شارع jalan jl jl. đường thanon"
);
/** Street words that are everyday words too: only before a capitalized name. */
const MAYBE_STREET = cased(
  "place cours passage route square villa via piazza corso largo plaza praça praca strada"
);
/** The last is Portuguese "R. Augusta 24", never the initial in "Ben R. Stone 12". */
const NAMED_THEN_NUMBER = String.raw`${cased("via piazza corso largo plaza praça strada")}|(?<!\p{Lu}[\p{L}\p{M}.]*\s)R\.`;
/** "Nº", "No.", "nr." or a comma before the number. */
const BEFORE_NUMBER = String.raw`,?${SPACE}*(?:[nN](?:[º°.]|[oOrR][.:]?)?${SPACE}*)?`;

const ENGLISH = String.raw`(?:${cased("street road avenue lane boulevard highway crescent")}|St|Rd|Ave|Ln|Blvd|Hwy|Dr|Ct|Pkwy|Drive|Court|Way|Terrace|Parkway|Alley|Square|Place|Close|Soi)`;
/** What a number before a capitalized word counts, never a street: "15 Minute Drive", "2 Bed Terrace". */
const COUNTED = String.raw`(?!(?:AM|PM|Uhr|Mins?|Minutes?|Hours?|Days?|Weeks?|Months?|Years?|More|In|On|At|Of|Bed|Beds|Bedrooms?|People|Km|Miles?)(?!\p{L}))`;
/** German words with a street's ending that are none. */
const NO_STREET =
  "(?!(?:Park|Sitz|Stell|Spiel|Arbeits|Steh|Liege)platz|(?:Um|Hin|Rück|Arbeits)weg)";
const POSTCODE = String.raw`(?:\d{4,6}(?:-\d{3,4})?|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})(?![\p{L}\p{N}])`;
const TOWN = String.raw`${CAPITAL}(?:[ -]${CAPITAL}){0,3}`;
/** What may follow a street: districts and towns after commas, a postcode with its town, or the two alone on the next line. */
const TAIL = String.raw`(?:,[ ]*${TOWN}(?=[ ]*(?:[,\n]|$|${POSTCODE}))){0,4}(?:[ ]*,?[ ]*${POSTCODE}(?:,?[ ]+${TOWN})?|[ ]*,?\n[ ]*${POSTCODE},?[ ]+${TOWN})?(?:,[ ]*${TOWN}(?=[ ]*(?:[,.!?\n]|$)))?`;

const PATTERNS = [
  // 12 rue de la Paix
  String.raw`${START}${HOUSE},?${GAP}(?:(?:${STREET})${GAP}(?:${DAY}|${NAME})|(?:${MAYBE_STREET})${GAP}(?:${DAY}|${PROPER_NAME}))${TAIL}`,
  // Calle Mayor 12, ul. Prosta 5, Via Roma, 12
  String.raw`${START}(?:(?:${STREET})${GAP}(?:${DAY}|${NAME})|(?:${NAMED_THEN_NUMBER})${GAP}(?:${DAY}|${PROPER_NAME}))${BEFORE_NUMBER}(?!\d{1,2}${GAP}(?:de${GAP})?(?:${MONTH})(?!\p{L}))${HOUSE}${TAIL}`,
  // 221B Baker Street, 99/1 Sukhumvit Rd., 99/1 Pattanakan 30 Rd
  String.raw`${START}${HOUSE},?${GAP}(?:[NSEW]\.?${GAP})?${COUNTED}(?:(?:${CAPITAL}|\d{1,3}(?:st|nd|rd|th))${GAP}){1,4}(?:\d{1,3}\s?(?:[rR]d|[rR]oad)|${ENGLISH})(?![\p{L}\p{M}])\.?(?:${SPACE}${ADDRESS_DIGIT}{1,3}(?![\p{L}\p{N}:.,%]))?${TAIL}`,
  // 99/1 Sukhumvit Soi 11, Soi Ari 4, 99/1 Moo 5
  String.raw`${START}(?:${HOUSE},?${GAP})?(?:${CAPITAL}${GAP}){0,3}(?:${cased("soi")}|Moo|moo)${GAP}(?:${CAPITAL}${GAP}){0,3}${HOUSE}(?:,?${GAP}${CAPITAL}(?:${GAP}${CAPITAL}){0,2}${GAP}(?:Rd|Road|Alley)(?![\p{L}\p{M}])\.?)?${TAIL}`,
  // Lindenstraße 12, Berliner Str. 3, Keizersgracht 10, Storgatan 5
  String.raw`${START}(?:${CAPITAL}${GAP})?(?:${NO_STREET}\p{Lu}[\p{L}\p{M}-]{1,40}(?:stra(?:ß|ss)e|str\.|platz|allee|gasse|damm|weg|straat|laan|plein|gracht|kade|gatan|vägen|gade|vej|veien|gata|katu)|\p{Lu}[\p{L}\p{M}]+${GAP}(?:Stra(?:ß|ss)e|Str\.|Allee|Platz|Weg))${GAP}${HOUSE}${TAIL}`,
  // Atatürk Caddesi No: 12, Kossuth utca 5
  String.raw`${START}${CAPITAL}(?:${GAP}${CAPITAL}){0,3}${GAP}(?:Caddesi|Cad\.|Sokak|Sokağı|Sok\.|utca|tér)${BEFORE_NUMBER}${HOUSE}${TAIL}`,
  // 99/1 ถนนสุขุมวิท, ซอยอารีย์ 4
  String.raw`(?:${START}${HOUSE}\s*)(?:หมู่\s*\d{1,3}\s*)?(?:ซอย|ถนน|ซ\.|ถ\.)\s*[\p{Script=Thai}]{2,40}(?:\s*\d{1,3}(?!\d))?|(?:ซอย|ถนน)\s*[\p{Script=Thai}]{2,40}\s*\d{1,3}(?:/\d{1,3})?(?!\d)`,
  // 東京都渋谷区神南1-2-3, 北京市朝阳区建国路88号, 서울시 강남구 테헤란로 12
  String.raw`[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{1,12}(?:[都道府県区町村]|市(?![场場]))[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{0,12}\d{1,4}(?:丁目|番地?|号|[-−]\d{1,4}){1,3}(?:\d{1,4}(?:番地?|号)?){0,2}`,
  String.raw`[\p{Script=Han}]{2,16}[路街巷弄道]\s?\d{1,5}\s?[号號]`,
  String.raw`[\p{Script=Hangul}]{1,8}[시구군]\s[\p{Script=Hangul}\d]{1,12}(?:로|길)\s?\d{1,4}(?:-\d{1,4})?(?![\d\p{Script=Hangul}])`,
].map((p) => new RegExp(p, "gu"));

/** Links and mail addresses hold numbers and street words of their own. */
const LINKS = /https?:\/\/\S+|(?<!\S)[^\s@]+@\S+/gu;
const DIGITS = /[0-9٠-٩]/u;
const TRAILING = /[\s,]+$/u;

export function addressesIn(text: string): string[] {
  if (
    text.length > MOST_CHARS ||
    !DIGITS.test(text) ||
    ENDLESS_LINE.test(text)
  ) {
    return [];
  }
  const plain = text.replaceAll(LINKS, (link) => "\u0000".repeat(link.length));
  const found = PATTERNS.flatMap((pattern) =>
    [...plain.matchAll(pattern)].map((m) => ({
      end: m.index + m[0].replace(TRAILING, "").length,
      start: m.index,
    }))
  ).toSorted((a, b) => a.start - b.start || b.end - a.end);
  const kept: string[] = [];
  let through = 0;
  for (const { end, start } of found) {
    if (start >= through) {
      kept.push(text.slice(start, end));
      through = end;
    }
  }
  return [...new Set(kept)];
}
