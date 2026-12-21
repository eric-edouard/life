import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

import {
  certificateRetryMsOf,
  certificateStateOf,
  isSignUpDueOf,
  originToWriteOf,
  publicKeyShaOf,
  strangersOf,
} from "./web-address-rules";

const DAY = 86_400_000;

test("the web address becomes the origin only when none is set: never over his own, a tunnel's, or a connector turned off", () => {
  const web = "https://k7p2m9x4qa.hostedbyme.app";
  expect(originToWriteOf(undefined, web)).toBe(web);
  expect(originToWriteOf({}, web)).toBe(web);
  expect(
    originToWriteOf({ off: true, origin: "https://life.example.com" }, web)
  ).toBeNull();
  expect(
    originToWriteOf({ origin: "https://life.example.com" }, web)
  ).toBeNull();
  expect(originToWriteOf({ off: true }, web)).toBeNull();
  const next = "https://new.example.org";
  const old = "https://old.example.org";
  expect(originToWriteOf({ origin: old }, next, old)).toBe(next);
  expect(originToWriteOf({ origin: old, off: true }, next, old)).toBeNull();
  expect(
    originToWriteOf({ origin: "https://personal.example.org" }, next, old)
  ).toBeNull();
});

test("a certificate is due at two thirds of its life, and a warning within 10 days of its end", () => {
  const notBefore = new Date("2026-12-01T00:00:00Z");
  const notAfter = new Date(notBefore.getTime() + 90 * DAY);
  const at = (days: number) => new Date(notBefore.getTime() + days * DAY);
  expect(certificateStateOf({ notAfter, notBefore }, at(59))).toEqual({
    isDue: false,
    isEnding: false,
  });
  expect(certificateStateOf({ notAfter, notBefore }, at(60)).isDue).toBe(true);
  expect(certificateStateOf({ notAfter, notBefore }, at(81)).isEnding).toBe(
    true
  );
});

test("the transparency watch names only the certificates whose key isn't this Mac's", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ours = publicKeyShaOf(
    privateKey.export({ format: "pem", type: "pkcs8" })
  );
  expect(ours).toHaveLength(64);
  expect(
    strangersOf(
      [
        { id: "1", not_before: "2026-12-02T00:00:00Z", pubkey_sha256: ours },
        {
          id: "2",
          not_before: "2026-12-02T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
        // His own domain's older certificate, from before he added it: not a stranger.
        {
          id: "3",
          not_before: "2026-01-01T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
      ],
      ours,
      Date.parse("2026-12-01T00:00:00Z")
    )
  ).toEqual(["2"]);
});

// Regression case: web-address-certificate-soon (a failed first certificate waited an hour, while setup said it finishes by itself).
test("a first certificate that failed is tried again within minutes, doubling, then left to the hourly check", () => {
  expect([0, 1, 2, 3, 4, 5].map(certificateRetryMsOf)).toEqual([
    60_000,
    120_000,
    240_000,
    480_000,
    960_000,
    null,
  ]);
});

// Regression case: web-address-signup-retry (any kept proof without an address is signed up immediately by the hourly check, with no artificial pick wait).
test("any kept proof without an address is signed up immediately by the hourly check", () => {
  const proof = { attestation: "a", challenge: "c", keyId: "k" };
  expect(isSignUpDueOf({ proof })).toBe(true);
  expect(isSignUpDueOf({})).toBe(false);
  expect(
    isSignUpDueOf({
      address: "k7p2m9x4qa.hostedbyme.app",
      proof,
    })
  ).toBe(false);
});
