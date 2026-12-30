import { expect, test } from "bun:test";

import { LOCAL_SPEECH_LANGUAGES } from "../../core/local-speech-languages";
import { addressesIn } from "./message-addresses";

// Every address here is made up.
const WRITTEN: [string, string][] = [
  ["12 rue de la Paix\nMerci !", "12 rue de la Paix"],
  ["J'habite 3 rue Bleue\nOk", "3 rue Bleue"],
  ["12 rue de la Paix. Merci", "12 rue de la Paix"],
  ["12 rue du Bac. Merci", "12 rue du Bac"],
  ["12 rue du Lac. Tu viens ?", "12 rue du Lac"],
  ["3 rue du Roi. A demain", "3 rue du Roi"],
  ["12 rue de la Paix\n2026 sera top", "12 rue de la Paix"],
  ["12 rue de la Paix\u2028Merci", "12 rue de la Paix"],
  ["123 Sunset Dr. See you", "123 Sunset Dr."],
  ["Schulweg 5, 80331 München", "Schulweg 5, 80331 München"],
  ["12 Mill Lane\n2 people", "12 Mill Lane"],
  ["12 rue du 8 Mai 1945, 69002 Lyon", "12 rue du 8 Mai 1945, 69002 Lyon"],
  ["10 place du 11 novembre 1918", "10 place du 11 novembre 1918"],
  ["Via 25 Aprile 3, Milano", "Via 25 Aprile 3, Milano"],
  ["Calle 2 de Mayo 14", "Calle 2 de Mayo 14"],
  ["Rua 25 de Abril 4, Porto", "Rua 25 de Abril 4, Porto"],
  ["12 rue J.-J. Rousseau, 75001 Paris", "12 rue J.-J. Rousseau, 75001 Paris"],
  ["12 bd J.F. Kennedy", "12 bd J.F. Kennedy"],
  ["12 rue Bleue.\nOn Se Voit Demain", "12 rue Bleue"],
  ["Via Roma 12\nCiao", "Via Roma 12"],
  ["12 Mill Lane\nSee You", "12 Mill Lane"],
  ["5 rue St. Germain", "5 rue St. Germain"],
  ["je suis au 12 rue de la paix tu viens ?", "12 rue de la paix"],
  [
    "RDV 4 bis, avenue Victor Hugo, 75016 Paris à 20h",
    "4 bis, avenue Victor Hugo, 75016 Paris",
  ],
  [
    "Adresse :\n8 place du Marché\n69002 Lyon\nmerci",
    "8 place du Marché\n69002 Lyon",
  ],
  ["on se voit 3 impasse Jean-Jaurès, code 4521", "3 impasse Jean-Jaurès"],
  ["Calle Mayor 12, Madrid", "Calle Mayor 12, Madrid"],
  ["estoy en la calle de Alcalá, 45", "calle de Alcalá, 45"],
  ["Rua Augusta 100, 1100-053 Lisboa", "Rua Augusta 100, 1100-053 Lisboa"],
  ["ci vediamo in via Roma 12, Milano", "via Roma 12, Milano"],
  [
    "meet at 221B Baker Street, London NW1 6XE ok?",
    "221B Baker Street, London NW1 6XE",
  ],
  ["It's 350 5th Ave, New York", "350 5th Ave, New York"],
  [
    "99/1 Sukhumvit Soi 11, Bangkok 10110",
    "99/1 Sukhumvit Soi 11, Bangkok 10110",
  ],
  ["i'm on soi 11 now", "soi 11"],
  ["55/3 Moo 5, Chalong", "55/3 Moo 5, Chalong"],
  ["99/1 Lakeside 30 Rd, Bangkok", "99/1 Lakeside 30 Rd, Bangkok"],
  ["12/3 Lake–River Road", "12/3 Lake–River Road"],
  ["120 Rama IV Road", "120 Rama IV Road"],
  [
    "Ich bin in der Lindenstraße 12, 10969 Berlin",
    "Lindenstraße 12, 10969 Berlin",
  ],
  ["Berliner Str. 3", "Berliner Str. 3"],
  ["Keizersgracht 10, Amsterdam", "Keizersgracht 10, Amsterdam"],
  ["Storgatan 5", "Storgatan 5"],
  ["ul. Prosta 5, Warszawa", "ul. Prosta 5, Warszawa"],
  ["улица Ленина 5", "улица Ленина 5"],
  ["Atatürk Caddesi No: 12", "Atatürk Caddesi No: 12"],
  ["Kossuth utca 5", "Kossuth utca 5"],
  ["Οδός Ερμού 12", "Οδός Ερμού 12"],
  ["רחוב הרצל 12", "רחוב הרצל 12"],
  ["العنوان شارع التحرير 12", "شارع التحرير 12"],
  ["Jl. Sudirman 10", "Jl. Sudirman 10"],
  ["12 đường Lê Lợi", "12 đường Lê Lợi"],
  ["อยู่ 99/1 ถนนสุขุมวิท", "99/1 ถนนสุขุมวิท"],
  ["ซอยอารีย์ 4", "ซอยอารีย์ 4"],
  ["東京都渋谷区神南1-2-3", "東京都渋谷区神南1-2-3"],
  ["北京市朝阳区建国路88号", "北京市朝阳区建国路88号"],
  ["서울시 강남구 테헤란로 12", "강남구 테헤란로 12"],
];

/** The languages Life hears on his computer: each has its usual ways of writing an address here. */
const HEARD: Record<(typeof LOCAL_SPEECH_LANGUAGES)[number][0], string[]> = {
  de: [
    "Hauptstr. 12",
    "Am Waldweg 7, 80331 München",
    "Goetheplatz 3",
    "Lange Straße 21, 20095 Hamburg",
  ],
  en: [
    "12 Mill Lane",
    "4B Station Road, Leeds",
    "1600 Harbor Blvd, Oakland, CA 94607",
    "7 King's Court",
  ],
  es: [
    "Avda. de la Constitución 8, 41001 Sevilla",
    "Plaza Mayor 3",
    "Carrer de Balmes, 120, Barcelona",
    "Paseo del Prado nº 5",
  ],
  fr: [
    "24 bd Voltaire",
    "7 ter allée des Tilleuls",
    "15 cours Lafayette, 69006 Lyon",
    "102 av. Jean Moulin",
  ],
  it: [
    "Viale Monza 45, 20127 Milano",
    "Piazza Garibaldi 2",
    "Corso Vittorio Emanuele, 10",
    "via dei Mille 8",
  ],
  pt: [
    "Avenida da Liberdade, 110",
    "Travessa das Flores 6, Porto",
    "Praça do Comércio 1",
    "R. do Carmo 14, Lisboa",
  ],
};

test.each(LOCAL_SPEECH_LANGUAGES.map(([code]) => code))(
  "message-address-in-a-spoken-language: %p",
  (code) => {
    for (const address of HEARD[code]) {
      expect(addressesIn(address)).toEqual([address]);
      expect(addressesIn(`ok : ${address}\n👍`)).toEqual([address]);
    }
  }
);

test.each(WRITTEN)("message-address-in-every-language: %p", (text, address) => {
  expect(addressesIn(text)).toEqual([address]);
});

test.each([
  "a nice place at 9",
  "place de 9 à 11",
  "le cours de 9h30",
  "3 cours de maths",
  "it's 5 square meters",
  "route 66 was fun",
  "2 places 45€",
  "via Zoom at 10",
  "order 123456789 shipped",
  "12/05 rendez-vous",
  "see you at 10:30 on the road",
  "https://example.com/12-rue-de-la-paix",
  "call 06 12 34 56 78",
  "on est 12 dans la rue",
  "rue de la paix",
  "Zimmer 12 im Hotel",
  "Je suis rue Bleue\n5 min",
  "rue Victor Hugo\n2 personnes",
  "Morgen um 10 Uhr Dr. Müller",
  "Je suis rue du 8 mai",
  "15 Minute Drive",
  "We need 3 More Days To Close",
  "See you at 8 In The Square",
  "2 Bed Terrace",
  "10 AM Meeting With Dr Smith",
  "Parkplatz 12",
  "Sitzplatz 34",
  "Der Umweg 10 Minuten",
  "我们市场部有12-15号人",
])("message-address-near-miss: %p", (text) => {
  expect(addressesIn(text)).toEqual([]);
});

test("two addresses in one message are both found, the same one once", () => {
  expect(addressesIn("12 rue Bleue ou 14 rue Verte ? 12 rue Bleue")).toEqual([
    "12 rue Bleue",
    "14 rue Verte",
  ]);
});

test("a page of hostile messages is read in no time", () => {
  const hostile = [
    "12 ",
    "Aa ",
    "12 rue de la ",
    "Rue A B C D ",
    "1/1/1-",
    "京都市",
    "1 A B C, ",
    "ซอยก",
    "’A",
    "Aa-",
  ].map((bit) => `${`1 ${bit.repeat(1000)}`.slice(0, 998)}\n`.repeat(4));
  hostile.push(`1 ${"a".repeat(991)}http\n`.repeat(4));
  const from = performance.now();
  for (const text of hostile.flatMap((t) =>
    Array.from({ length: 8 }, () => t)
  )) {
    addressesIn(text);
  }
  expect(performance.now() - from).toBeLessThan(1500);
});
