import { expect, test } from "bun:test";

import { parseIban, redact } from "./redact";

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
