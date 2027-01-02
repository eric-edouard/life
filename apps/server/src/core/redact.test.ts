import { expect, test } from "bun:test";

import {
  parseIban,
  redact,
  redactSpokenSecrets,
  redactSpokenTurns,
} from "./redact";

test("card numbers, IBANs and password lines are removed; long ids pass", () => {
  const text = [
    "Carte 4970 1234 5678 9012 exp 09/28",
    "IBAN FR76 3000 4000 0312 3456 7890 143",
    "Mot de passe wifi: bakery2026!",
    "photo 3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg",
    "Call Gaston at +33 6 00 00 00 02 tomorrow",
  ].join("\n");
  const out = redact(text);
  expect(out).not.toContain("4970 1234");
  expect(out).not.toContain("FR76");
  expect(out).not.toContain("bakery2026");
  // A sent photo's file name: its long id is a name, never "[token removed]".
  expect(out).toContain("photo 3EB0C4F5A1B2C3D4E5F6A7B8C9D0E1F2A3B4.jpeg");
  expect(out).toContain("Call Gaston at +33 6 00 00 00 02 tomorrow");
});

test("PGP and PEM key blocks are removed whole", () => {
  const text = [
    "Keys at bottom",
    "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    "lQdGBGXh+abc/def+ghi/jkl==",
    "-----END PGP PRIVATE KEY BLOCK-----",
    "Done",
  ].join("\n");
  const out = redact(text);
  expect(out).not.toContain("lQdGBGXh");
  expect(out).toContain("Keys at bottom");
  expect(out).toContain("Done");
});

test("the one IBAN a text holds, as written: a word after it cut back by its check digits; two, or a false one, give none", () => {
  expect(parseIban("IBAN FR76 3000 6000 0112 3456 7890 189 by 1 Dec")).toBe(
    "FR76 3000 6000 0112 3456 7890 189"
  );
  expect(parseIban("IBAN BE68 5390 0754 7034 BIC GKCCBEBB")).toBe(
    "BE68 5390 0754 7034"
  );
  expect(
    parseIban("BE68 5390 0754 7034 BIC, again BE68 5390 0754 7034 SEPA")
  ).toBe("BE68 5390 0754 7034");
  expect(
    parseIban("BE68 5390 0754 7034 or FR76 3000 6000 0112 3456 7890 189")
  ).toBeUndefined();
  expect(parseIban("IBAN BE69 5390 0754 7034")).toBeUndefined();
});

test("two-line bare-colon secret labels remove the value line too without swallowing blank-separated text", () => {
  const text = [
    "Login notes",
    "Password:",
    "SuperSecret123",
    "OTP:   ",
    "482910",
    "API Key:",
    "",
    "Keep this next paragraph",
    "Recovery phrase:",
    "alpha bravo charlie delta",
    "Final line stays",
  ].join("\n");
  const out = redact(text);
  expect(out).not.toContain("SuperSecret123");
  expect(out).not.toContain("482910");
  expect(out).not.toContain("alpha bravo charlie delta");
  expect(out).toContain("Login notes");
  expect(out).toContain("Keep this next paragraph");
  expect(out).toContain("Final line stays");
});

test("unambiguous prefixed credentials, Bearer tokens and URL credentials are redacted without false positives", () => {
  const tok = (prefix: string, body: string) => `${prefix}${body}`;
  const secrets = [
    tok("sk-", "1234567890abcdefghij"),
    tok("sk-ant-", "api03-1234567890abcdefghij"),
    tok("sk-proj-", "1234567890abcdefghij"),
    tok("sk-or-v1-", "1234567890abcdefghij"),
    tok("ghp_", "1234567890abcdefghij"),
    tok("gho_", "1234567890abcdefghij"),
    tok("ghu_", "1234567890abcdefghij"),
    tok("ghs_", "1234567890abcdefghij"),
    tok("ghr_", "1234567890abcdefghij"),
    tok("AKIA", "IOSFODNN7EXAMPLE"),
    tok("xoxb-", "1234567890-1234567890-abcdef"),
    tok("xoxp-", "1234567890-1234567890-abcdef"),
    tok("Bearer ", "eyJhbGciOiJIUzI1NiJ9.payload.sig"),
    "https://alice:hunter2@db.example.com/app",
    "http://svc:s3cr3t@internal.example.test/v1",
  ];
  for (const s of secrets) {
    const out = redact(`prefix ${s} suffix`);
    expect(out).not.toContain("1234567890");
    expect(out).not.toContain("IOSFODNN7EXAMPLE");
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("s3cr3t");
    expect(out).toContain("[secret removed]");
  }

  // Negative cases: ordinary prose, IDs, UUIDs, 12-digit IDs, normal URLs must stay intact.
  const safe = [
    "Bearer of bad news arrived today",
    "obs_0123456789abcdef0123456789",
    "550e8400-e29b-41d4-a716-446655440000",
    "Order 123456789012 shipped",
    "https://example.com/path?email=alice@example.com",
    tok("not_a_prefix_sk-", "1234567890abcdefghij"),
  ];
  for (const line of safe) {
    expect(redact(line)).toBe(line);
  }
});

test("source credentials and access codes leave adjacent context and no matching value", () => {
  for (const [label, value] of [
    ["WIFI:T:WPA;S:Cafe;P:", "tulip123;;"],
    ["Door code is ", "7491#"],
    ["Safe combination: ", "35-28-67"],
    ["Code d’accès : ", "4789"],
    ["Wi-Fi key:\r\n", "lilac-42"],
    ["OPENAI_API_KEY=", "example-lilac"],
    ["DB_PASSWORD=", "example-lilac"],
    ["PRIVATE_KEY=", "example-lilac"],
    ['"clientSecret": ', '"example-lilac"'],
    ["ACCESS_TOKEN=", "example-lilac"],
    ["Verification code is ", "273991"],
    ["Your sign-in code\nPlease use this to continue\n", "7 2 4 9 2 5"],
    ["Your login code\n", "123456"],
    ["", "github_pat_1234567890abcdefghij_1234"],
    ["", "glpat-1234567890abcdefghij"],
    ["Recovery phrase:\nalpha bravo delta\n", "juniper amber lilac"],
  ] as const) {
    const safe = redact(`Arrive Tuesday\n${label}${value}\nBring lunch`);
    expect(safe).not.toContain(value);
    expect(safe).toStartWith("Arrive Tuesday\n");
    expect(safe).toEndWith("\nBring lunch");
    expect(redact(safe)).toBe(safe);
  }
});

test("discussion of access, Wi-Fi and ordinary codes keeps its meaning", () => {
  const prose = [
    "Ask for the door code tomorrow",
    "Wi-Fi: ask reception",
    "Review the access code policy",
    "Order code 123456",
    "Your train leaves at 18:25",
    "Rotate the private key next week",
    "Model version v2 and receipt ref A-4873",
    "Inspect the API documentation",
  ].join("\n");
  expect(redact(prose)).toBe(prose);
});

test("speech keeps surrounding sentences, references and harmless label mentions", () => {
  for (const text of [
    "pin this message",
    "token budget",
    "I forgot my password",
    "order #1234567890123456",
    "Order 112-3456789-1234567",
    "Tracking US26ABCD1234EFGH5678",
    "I never got the OTP.\n2026",
    "https://example.test/receipt?number=1234567890123",
  ])
    expect(redactSpokenSecrets(text)).toBe(text);
  for (const secret of [
    "OTP: 123456",
    "PIN is 4829",
    "CVV: 412",
    "passcode 7491",
    "code secret 1234",
    "Door code: 4029",
    "Code d’accès : 7501",
    "safe combination: 13-27-55",
    "WIFI:T:WPA;S:Cafe;P:tulip\\;\\;123;;",
    "ghp_1234567890abcdefghij",
    "4111 1111 1111 1111",
    "BE68 5390 0754 7034",
  ]) {
    const safe = redactSpokenSecrets(`Meet Sam. ${secret}. Meet at noon.`);
    expect(safe).toStartWith("Meet Sam. ");
    expect(safe).toEndWith(". Meet at noon.");
    expect(safe).not.toContain(secret);
    expect(redactSpokenSecrets(safe)).toBe(safe);
  }
  for (const label of [
    "password is",
    "passphrase:",
    "API key =",
    "mot de passe est",
    "mdp:",
    "Wi-Fi key is",
    "seed phrase:",
    "recovery key:",
  ]) {
    const safe = redactSpokenSecrets(
      `Before. ${label} dotted.value other words.\nAfter.`
    );
    expect(safe).toStartWith("Before. ");
    expect(safe).not.toMatch(/dotted|value|other words/);
    expect(safe).toEndWith("\nAfter.");
  }
});

test("speech masks each credential in one turn", () => {
  const safe = redactSpokenSecrets("PIN 1732 and CVV 654. Call tomorrow.");
  expect(safe).not.toMatch(/1732|654/);
  expect(safe).toEndWith("Call tomorrow.");
});

test("speech is protected across windows before slicing, without changing turn positions", () => {
  for (const prompt of ["Here is my OTP:", "Your login code", "PIN is"]) {
    const input = Object.freeze([
      prompt,
      "",
      "  ",
      "7 2 4 9 2 5. Meet at noon",
    ]);
    const out = redactSpokenTurns(input);
    expect(out.slice(1)).toEqual(["", "  ", "[secret removed]. Meet at noon"]);
    expect(redactSpokenTurns([prompt, "Never mind"])).toEqual([
      prompt,
      "Never mind",
    ]);
  }
  expect(redactSpokenTurns(["OTP:", "123456. Meet at noon"])[1]).toBe(
    "[secret removed]. Meet at noon"
  );
  expect(redactSpokenTurns(["Password is", "", "alpha bravo"])[2]).toBe(
    "[secret removed]"
  );
  expect(
    redactSpokenTurns([
      "Recovery phrase:",
      "alpha bravo charlie",
      "delta echo foxtrot",
      "Meet at noon",
    ])
  ).toEqual([
    "Recovery phrase:",
    "[secret removed]",
    "[secret removed]",
    "Meet at noon",
  ]);
});

test("speech protects complete and unterminated key blocks including silent turns", () => {
  const begin = "-----BEGIN " + "PRIVATE KEY-----";
  const end = "-----END PRIVATE KEY-----";
  const out = redactSpokenTurns([
    `Before ${begin}`,
    "",
    "fakeMaterial",
    `${end} after`,
    `${begin}fake${end}`,
    "Keep",
    begin,
    "more",
  ]);
  expect(out).toEqual([
    "Before [secret removed]",
    "",
    "[secret removed]",
    "[secret removed] after",
    "[secret removed]",
    "Keep",
    "[secret removed]",
    "[secret removed]",
  ]);
});

test("spoken assignments and code prompts span turns and Windows lines", () => {
  for (const prompt of [
    "Password is:",
    "Mot de passe est :",
    "Wi-Fi key is:",
    "API key is =",
    "Recovery key is:",
  ]) {
    expect(redactSpokenTurns([prompt, "fixture"])[1]).toBe("[secret removed]");
    expect(redactSpokenSecrets(`${prompt}\r\nfixture`)).not.toContain(
      "fixture"
    );
  }
  for (const prompt of ["Your login code", "OTP:"]) {
    const safe = redactSpokenSecrets(`${prompt}\r\n123456. Meet at noon`);
    expect(safe).not.toContain("123456");
    expect(safe).toEndWith("Meet at noon");
  }
});

test("recovery headers of any case protect consecutive word lists", () => {
  for (const label of ["Recovery Phrase", "SEED PHRASE", "Mnemonic Phrase"]) {
    const text = `${label}:\r\nalpha bravo delta\r\njuniper amber lilac\r\nKeep this sentence.`;
    for (const safe of [redact(text), redactSpokenSecrets(text)]) {
      expect(safe).not.toMatch(/alpha|juniper/);
      expect(safe).toEndWith("Keep this sentence.");
    }
  }
});

test("assignment spacing stays horizontal and preserves unrelated words", () => {
  for (const space of [" ", "\u00a0", "\u202f", "\u2009"]) {
    const prompt = `Gate code${space}:${space}`;
    const benign = `Order${space}: 12345678`;
    expect(redact(`${prompt}9274\n${benign}`)).toBe(
      `${prompt}[secret removed]\n${benign}`
    );
    expect(redactSpokenSecrets(`${prompt}9274. ${benign}`)).toBe(
      `${prompt}[secret removed]. ${benign}`
    );
    expect(redactSpokenTurns([prompt, "9274. Meet at noon"])).toEqual([
      prompt,
      "[secret removed]. Meet at noon",
    ]);
    expect(redactSpokenSecrets(`${prompt}92${space}74`)).toBe(
      `${prompt}[secret removed]`
    );
    expect(redact(`Gate code is${space}9274`)).not.toContain("9274");
    for (const label of ["Private key", "Passphrase", "Wi-Fi key"]) {
      expect(redact(`${label}${space}is syntheticvalue`)).not.toContain(
        "syntheticvalue"
      );
    }
    const grouped = ["9", "2", "7", "4"].join(space);
    expect(
      redact(`Verification code${space}:${space}${grouped}`)
    ).not.toContain(grouped);
    expect(
      redact(`Your verification code is\n${space}482${space}913\n${benign}`)
    ).toEndWith(`[secret removed]\n${benign}`);
    expect(
      redactSpokenSecrets(`Card number${space}:${space}1234 5678 9012 3456`)
    ).not.toContain("3456");
    const key = `Private key${space}:${space}`;
    expect(redactSpokenTurns([key, "syntheticvalue"])).toEqual([
      key,
      "[secret removed]",
    ]);
    const unrelated = `Ask about the gate code${space}\n: 12345678`;
    expect(redact(unrelated)).toBe(unrelated);
    expect(redactSpokenSecrets(unrelated)).toBe(unrelated);
  }
});

for (const label of ["Gate code", "Private key", "Password", "PIN"]) {
  test(`source protects ${label} values across spaced line breaks`, () => {
    for (const space of ["\u00a0", "\u202f"]) {
      const after = `Order${space}: 12345678`;
      const value = label === "PIN" ? "4826" : "syntheticvalue";
      const split = label === "PIN" ? `\n${space}` : `${space}\r\n`;
      const safe = redact(`${label}:${split}${value}\n${after}`);
      expect(safe).not.toContain(value);
      expect(safe.endsWith(`\n${after}`)).toBe(true);
    }
  });
}

test("an ordinary message that names a password, a PIN or a token is read whole, in English and French", () => {
  for (const text of [
    "I need one more detail before I can file it: your booking password. I'll send you a secure page.",
    "Your password is expired, reset it from the app.",
    "The token was revoked this morning.",
    "I forgot my password again, can you help?",
    "Please pin the message from Sam",
    "It asks me for a PIN code",
    "Our token budget is 4000 a day",
    "Someone who knows your password is trying to sign in",
    "Password: see the note I left you",
    "Set your password: https://example.test/start",
    "Il me demande un code PIN",
    "J'ai oublié mon mot de passe",
    "Votre mot de passe a été modifié.",
    "Le mot de passe est incorrect, réessaie",
    "Mot de passe : cliquez sur le lien ci-dessous",
    "Votre mot de passe expire dans 15 jours",
    "On se retrouve à 18:30 pour le code de la porte",
    "@187840394752196 can you look at this?",
    "Ticket 1745550001234, flight at 10:45",
  ])
    expect(redact(text)).toBe(text);
});

test("only the value goes: the words around it stay, in English and French", () => {
  for (const [text, shown] of [
    [
      "The Wi-Fi password is tulip42, see you at 8",
      "The Wi-Fi password is [secret removed]",
    ],
    [
      "Password for the guests: tulip. Come at 8",
      "Password for the guests: [secret removed]. Come at 8",
    ],
    [
      "tulip42! is the Wi-Fi password",
      "[secret removed]! is the Wi-Fi password",
    ],
    [
      "4821 is the door code, second floor",
      "[secret removed] is the door code, second floor",
    ],
    [
      "482913 is your verification code",
      "[secret removed] is your verification code",
    ],
    [
      "PIN for the card 4821, call me at 18:30",
      "PIN for the card [secret removed], call me at 18:30",
    ],
    ["Door code: tulip", "Door code: [secret removed]"],
    ["Password： 48213", "Password： [secret removed]"],
    [
      "Le mot de passe du wifi c'est tulipe",
      "Le mot de passe du wifi c'est [secret removed]",
    ],
    ["mdp 48213 pour la box", "mdp [secret removed] pour la box"],
    [
      "Le code PIN est 4821. À demain",
      "Le code PIN est [secret removed]. À demain",
    ],
    [
      "4821 c'est le digicode, 3e étage",
      "[secret removed] c'est le digicode, 3e étage",
    ],
    [
      "Votre code de vérification\n\n482913\n\nMerci",
      "Votre code de vérification\n\n[secret removed]\n\nMerci",
    ],
    [
      "Your access code:\n\n4821\nSee you",
      "Your access code:\n\n[secret removed]\nSee you",
    ],
    [
      "Reset your password: https://example.test/reset/a1b2c3d4e5f6a7b8c9d0?x=1",
      "Reset your password: https://example.test/reset/[secret removed]",
    ],
    [
      "https://example.test/start?token=abc123def",
      "https://example.test/start?token=[secret removed]",
    ],
    [
      "Pay with 4111 1111 1111 1111 12/28 please",
      "Pay with [number removed]/28 please",
    ],
  ] as const) {
    expect(redact(text)).toBe(shown);
    expect(redact(shown)).toBe(shown);
  }
});

test("an assigned password, phrase or code is hidden however ordinary it looks, in text and speech", () => {
  for (const [text, value] of [
    ["Password: My-Blue-House!", "Blue"],
    ["Password: my blue house", "blue"],
    ["Password: open", "open"],
    ["Password is spring", "spring"],
    ["Mot de passe : Mon@Chat42!", "Chat"],
    ["Le mot de passe est café", "café"],
    ["Use Mon@Chat42! as the password", "Chat"],
    ["Your verification code is aB7k92", "7k92"],
    ["Votre code de vérification est ABcd42", "cd42"],
    ["Your OTP is 12ab34", "ab34"],
    ["Le code de la porte c'est 12ab34", "ab34"],
    ["Card 3782 822463 10005 12/28", "822463"],
    ["3782 822463 10005 12/28", "822463"],
    ["12/28 3782 822463 10005", "822463"],
  ] as const) {
    expect(redact(text)).not.toContain(value);
    expect(redactSpokenSecrets(text)).not.toContain(value);
    expect(redact(redact(text))).toBe(redact(text));
  }
  for (const text of [
    "The door code is tulip",
    "Le code de la porte est tulipe",
    "12ab34 is your login code",
  ])
    expect(redact(text)).not.toMatch(/tulip|ab34/);
});

test("a recovery phrase is hidden under a bare heading, beside its name and one word a line; talk of one is not", () => {
  const words =
    "alpha beta gamma delta epsilon zeta north east south west day night";
  for (const text of [
    `Seed phrase\n${words}`,
    `My recovery phrase\n\n${words}`,
    `Phrase de récupération\n${words}`,
    `seed phrase ${words}`,
    `This is the seed phrase, keep it safe\n${words}`,
    `Recovery phrase\n${words.replaceAll(" ", "\n")}`,
    `Recovery phrase:\n${words
      .split(" ")
      .map((w, i) => `${i + 1}. ${w}`)
      .join("\n")}`,
  ])
    for (const safe of [redact(text), redactSpokenSecrets(text)])
      expect(safe).not.toMatch(/alpha|gamma|night/);
  for (const text of [
    "Never share your recovery phrase with anyone, not even me.\nSee you at 8",
    "I wrote my seed phrase on paper and put it in the safe",
    "J'ai noté ma phrase de récupération dans le carnet",
  ])
    expect(redact(text)).toBe(text);
});

test("a sentence that goes on after the label stays whole", () => {
  for (const text of [
    "The password is the same as last time",
    "Your password is working again",
    "The access token was rotated this morning",
    "The door code is on the back of the card",
    "The security code is missing",
    "Le mot de passe est le même",
    "Le code de la porte est dans le carnet",
    "Password: sent by mail yesterday",
    "https://example.test/groups/361234567890126/posts",
    "Calls a day (372 822 463 100 051 224)",
  ])
    expect(redact(text)).toBe(text);
});

/** What each reader still shows of `secret` in `text`. */
const leaksOf = (text: string, secret: RegExp) =>
  [redact(text), redactSpokenSecrets(text)].filter((safe) => secret.test(safe));

test("redact-shapes: each label, assignment and shape of password hides in text and speech", () => {
  for (const label of ["Password", "The Wi-Fi password", "Mot de passe", "mdp"])
    for (const assigned of [": ", " : ", " is ", " est ", "="])
      for (const value of [
        "Hidden!!",
        "Hidden",
        "My-Blue-House!",
        "Mon@Chat42!",
        "Spring",
        "tulip",
        "correct-horse",
        "Changed2027",
        "the.cat.sat",
        "Open Sesame!",
        "My Blue House!",
        "The Blue House",
        "correct horse battery staple",
        "Use The Force",
        "See You Soon",
        "The Lord of the Rings",
        "Le Seigneur des Anneaux",
        "In the Mood for Love",
        "hidden valley ranch",
      ])
        for (const after of ["", " (temporary)", ", see you at 8", "\nThanks"])
          expect(
            leaksOf(
              `${label}${assigned}${value}${after}`,
              new RegExp(value.slice(0, 5).replaceAll(".", "\\."), "u")
            )
          ).toEqual([]);
});

test("redact-shapes: a recovery phrase hides however its lines are cut, numbered or capitalized", () => {
  const words =
    "alpha beta gamma delta epsilon zeta north east south west day night".split(
      " "
    );
  const capital = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  for (const heading of [
    "Seed phrase",
    "Seed phrase (12 words)",
    "My recovery phrase:",
    "Phrase secrète",
  ])
    for (const perLine of [1, 2, 3, 4, 6, 12])
      for (const isNumbered of [false, true])
        for (const caseOf of [
          (w: string) => w,
          (w: string, i: number) => (i % perLine === 0 ? capital(w) : w),
          capital,
        ]) {
          const lines = Array.from({ length: words.length / perLine }, (_, l) =>
            words
              .slice(l * perLine, (l + 1) * perLine)
              .map(
                (w, i) =>
                  `${isNumbered ? `${l * perLine + i + 1}. ` : ""}${caseOf(w, i)}`
              )
              .join(" ")
          );
          expect(
            leaksOf(
              `${heading}\n${lines.join("\n")}`,
              /alpha|beta|gamma|epsilon|south|night/i
            )
          ).toEqual([]);
        }
});

test("redact-shapes: a code hides whole before and after its label, in text and speech", () => {
  for (const code of [
    "ABcd42",
    "aB7k92",
    "12ab34",
    "abcd42",
    "AB12CD",
    "ABCDEF",
    "482913",
    "482-913",
  ])
    for (const text of [
      `${code} is your verification code`,
      `${code} est votre code de vérification`,
      `${code}, c'est le code de la porte`,
      `Use ${code} as your login code`,
      `${code} is your one-time verification code`,
      `${code} is your Blue Reef Bank verification code`,
      `${code} - Acme verification code`,
      `${code}: Blue Reef login code`,
      `Acme: your verification code is ${code}.`,
      `${code} est votre nouveau code de confirmation`,
      `Your verification code is ${code}`,
      `Votre code de vérification est ${code}`,
      `OTP: ${code}`,
      `Your door code: ${code}. See you`,
    ])
      expect(
        leaksOf(text, new RegExp(`${code.slice(0, 3)}|${code.slice(-3)}`))
      ).toEqual([]);
});

test("redact-shapes: a valid card hides however it is spaced and whatever stands beside it", () => {
  for (const digits of [
    "378282246310005",
    "30569309025904",
    "4111111111111111",
  ])
    for (const sizes of [
      [19],
      [4, 6, 5],
      [4, 4, 4, 4],
      [5, 5, 5, 5],
      [3, 3, 3, 3, 3, 3],
    ])
      for (const gap of [" ", "-"]) {
        let at = 0;
        const number = [...sizes, 19]
          .map((n) => digits.slice(at, (at += n)))
          .filter(Boolean)
          .join(gap);
        for (const text of [
          number,
          `${number} 12/28`,
          `${number} 12/28 123`,
          `12/28 ${number}`,
          `Carte ${number} exp 12/28`,
        ])
          expect(leaksOf(text, new RegExp(number.slice(0, 11)))).toEqual([]);
      }
});

test("redact-shapes: what a sentence says of a password or a code stays, in text and speech", () => {
  for (const text of [
    "The password is case sensitive",
    "Your password is set to expire in 3 days.",
    "Your password is about to expire",
    "Your password is expired. Reset it today",
    "Your password is correct but the site is down",
    "Your password is valid until Friday",
    "Votre mot de passe est valide jusqu'à demain",
    "Votre mot de passe est expiré, cliquez ici",
    "Password: open the app and choose one",
    "Password: see note",
    "Sam42 sends the door code in 15minutes",
    "Password: See the mail from Sam",
    "Your password is being reset.",
    "Your password is being changed by Sam",
    "The password is with Sam",
    "The password is the Netflix one",
    "Your access token is expiring soon",
    "Votre code de vérification est valable 10 minutes",
    "Le mot de passe est celui du wifi",
    "The password is used everywhere",
    "Door code: ask Sam",
    "The password is the usual one",
    "The password is your birthday",
    "The password is hidden under the router",
    "The password is wrong!",
    "Le mot de passe est le tien",
    "Le mot de passe est le même que d'habitude",
    "Le mot de passe est trop court",
    "Le mot de passe est sur le frigo",
    "The door code is not working",
    "The login code is for Sam",
    "Le code de la porte est toujours le même",
    "Mot de passe : voir le mail de Sam",
    "Sam42 is asking for the door code",
    "The seed phrase is in the safe\nThanks",
    "I lost my recovery phrase\nWhat now",
    "The password is somewhere in my notes",
    "The password is now working",
    "The door code is easy to remember",
    "The door code is in 1Password",
  ])
    for (const safe of [redact(text), redactSpokenSecrets(text)])
      expect(safe).toBe(text);
});

test("redact-shapes: a value after an adverb, a plural or a short label hides", () => {
  for (const text of [
    "The password is now tulip",
    "Le mot de passe est maintenant tulipe",
    "pwd: tulip",
    "Passwords: tulip and rose",
    "Mot de passe provisoire : tulipe",
  ])
    expect(leaksOf(text, /tulip/)).toEqual([]);
});

test("redact-shapes: the messages services send hide their code whole, wherever they put it", () => {
  for (const code of [
    "abcd42",
    "ABcd42",
    "12ab34",
    "AB12CD",
    "482913",
    "482 913",
    "482-913",
    "4821",
  ])
    for (const message of [
      (c: string) => `<#> ${c} is your Acme verification code`,
      (c: string) =>
        `${c} is your Acme code. Don't share this verification code`,
      (c: string) => `${c} — your login code`,
      (c: string) => `[Acme] Verification code: ${c}`,
      (c: string) => `Enter ${c} as your confirmation code`,
      (c: string) => `Use verification code ${c} to sign in`,
      (c: string) => `Dear customer, ${c} is your one time password`,
      (c: string) => `OTP ${c} for your purchase`,
      (c: string) => `Your login code\n${c}`,
      (c: string) => `Verification code\n\n${c}\n\nThanks`,
      (c: string) => `Confirmation code for your order is ${c}`,
      (c: string) => `Your security code ${c} (valid 5 min)`,
      (c: string) => `Your password has been reset to ${c}`,
      (c: string) => `New password ${c}`,
      (c: string) => `Code de vérification Acme : ${c}`,
      (c: string) => `Votre code d'accès est le ${c}`,
      (c: string) =>
        `${c} est votre code de connexion Acme, code de vérification`,
      (c: string) => `Votre mot de passe temporaire : ${c}`,
    ]) {
      const safe = redact(message(code));
      expect(safe).toContain("[secret removed]");
      expect(safe).not.toContain(code);
      expect(safe).not.toContain(code.slice(-3));
    }
});

test("redact-shapes: a password set or changed to a value hides it; the news that it was changed stays", () => {
  for (const value of ["TempPass!", "tulip", "Blue House", "482913"])
    for (const text of [
      `Your password is being reset to ${value}`,
      `Your password has been reset to ${value}. Sign in to change it.`,
      `Your password was changed to ${value}`,
      `The Wi-Fi password is now set to: ${value}`,
      `I changed the password to ${value}`,
      `Set the Wi-Fi password to ${value}`,
      `Please change the password for the guests to ${value}`,
      `J'ai changé le mot de passe en ${value}`,
      `Mets le mot de passe du wifi à ${value}`,
      `The password got changed to ${value}, tell Sam`,
      `Votre mot de passe a été changé en ${value}`,
      `Le mot de passe est réinitialisé à ${value}`,
    ])
      expect(leaksOf(text, new RegExp(value.slice(0, 5)))).toEqual([]);
  expect(redact("The door code was changed to tulip")).not.toContain("tulip");
  for (const text of [
    "Your password is being reset.",
    "Your password was changed yesterday",
    "Your password has been reset by Sam",
    "Your password is set to expire in 3 days.",
    "Your password is set to never expire",
    "Reset your password to continue",
    "Change your password to protect your account",
    "Please change your password to something stronger",
    "Update your password to keep your account safe",
    "Réinitialisez votre mot de passe en quelques clics",
    "Modifiez votre mot de passe en cliquant ici",
    "Votre mot de passe peut être modifié en ligne",
    "The password was reset to the default one",
    "Votre mot de passe a été modifié hier",
    "Votre mot de passe a été modifié par Sam",
  ])
    for (const safe of [redact(text), redactSpokenSecrets(text)])
      expect(safe).toBe(text);
});
