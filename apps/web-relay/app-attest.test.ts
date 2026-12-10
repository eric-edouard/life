import { expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import {
  APPLE_APP_ATTEST_ROOT,
  cborOf,
  clientDataHashOf,
  verifyAttestation,
} from "./app-attest";
import { cbor, makeAttestation } from "./test-support/attestation";

const appId = "TEAM123456.com.example.life";
const clientDataHash = clientDataHashOf(
  Buffer.from("challenge"),
  "a".repeat(64),
  "https://acme/acct/1"
);
const made = makeAttestation(appId, clientDataHash);
const check = (over: Partial<Parameters<typeof verifyAttestation>[0]> = {}) =>
  verifyAttestation({
    appId,
    attestation: made.attestation,
    clientDataHash,
    keyId: made.keyId,
    rootPem: made.rootPem,
    ...over,
  });

test("a made-up attestation chained to its root passes, in the development environment", () => {
  expect(check()).toBe("development");
});

test("the pinned root is Apple's App Attestation Root CA", () => {
  const root = new X509Certificate(APPLE_APP_ATTEST_ROOT);
  expect(root.fingerprint256).toBe(
    "1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32"
  );
});

test("relay-attestation-rules: each broken rule refuses", () => {
  expect(() => check({ rootPem: undefined })).toThrow(
    "certificate chain not Apple's"
  );
  expect(() => check({ clientDataHash: Buffer.alloc(32) })).toThrow(
    "nonce mismatch"
  );
  expect(() => check({ keyId: Buffer.alloc(32) })).toThrow("key id mismatch");
  expect(() => check({ appId: "OTHER.com.example.life" })).toThrow(
    "another app's attestation"
  );
  expect(() => check({ now: new Date("2099-01-01") })).toThrow(
    "certificate out of date"
  );
  const bent = (bend: Parameters<typeof makeAttestation>[2]) => {
    const other = makeAttestation(appId, clientDataHash, bend);
    return () =>
      check({
        attestation: other.attestation,
        keyId: other.keyId,
        rootPem: other.rootPem,
      });
  };
  expect(bent({ aaguid: "notappattestxxxx" })).toThrow(
    "unknown App Attest environment"
  );
  expect(bent({ counter: 1 })).toThrow("counter not zero");
  expect(bent({ nonce: Buffer.alloc(32, 7) })).toThrow("nonce mismatch");
});

test("relay-attestation-garbage: garbage and lying CBOR throw, never allocate or loop", () => {
  expect(() => check({ attestation: Buffer.from("garbage") })).toThrow();
  expect(() => cborOf(Buffer.from([0x9a, 0xff, 0xff, 0xff, 0xff]))).toThrow(
    "CBOR cut short"
  );
  expect(() => check({ attestation: cbor({ fmt: "packed" }) })).toThrow(
    "not an App Attest attestation"
  );
  expect(cborOf(cbor({ a: [1, "x", Buffer.from([2])] }))).toEqual({
    a: [1, "x", Buffer.from([2])],
  });
});
