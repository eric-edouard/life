import { expect, test } from "bun:test";
import { createSign, generateKeyPairSync, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ANDROID_ATTESTATION_ROOTS,
  DEFAULT_ANDROID_APP_ID,
  DEFAULT_ANDROID_SIGNERS,
  parseDerNode,
  verifyAndroidAttestation,
} from "./android-attest";
import { clientDataHashOf } from "./app-attest";
import {
  buildKeyDescription,
  derBool,
  derCtxExplicit,
  derInt,
  derOctet,
  derSeq,
  derTlv,
  makeAndroidAttestation,
} from "./test-support/android-attestation";

const appId = DEFAULT_ANDROID_APP_ID;
const defaultSigner = DEFAULT_ANDROID_SIGNERS[0];
if (!defaultSigner) {
  throw new Error("expected default Android signer");
}
const signer: Buffer = defaultSigner;
const clientDataHash = clientDataHashOf(
  Buffer.from("challenge-bytes-for-android-test"),
  "a".repeat(64),
  "https://acme-v02.api.letsencrypt.org/acme/acct/1"
);
const made = makeAndroidAttestation(appId, signer, clientDataHash);

const check = (
  over: Partial<Parameters<typeof verifyAndroidAttestation>[0]> = {}
) =>
  verifyAndroidAttestation({
    appId,
    chain: made.chain,
    clientDataHash,
    rootsPem: [made.rootPem],
    signers: [signer],
    ...over,
  });

test("a synthetic Android Key Attestation passes in root-omitted, root-included, StrongBox, and TEE-appId modes", () => {
  expect(() => check()).not.toThrow();

  const withRoot = makeAndroidAttestation(appId, signer, clientDataHash, {
    includeRoot: true,
  });
  expect(() =>
    check({ chain: withRoot.chain, rootsPem: [withRoot.rootPem] })
  ).not.toThrow();

  const strongBox = makeAndroidAttestation(appId, signer, clientDataHash, {
    appIdInTee: true,
    attestationSecurityLevel: 2,
    attestationVersion: 300,
    includeVerifiedBootHash: true,
    keymasterSecurityLevel: 2,
    signers: [Buffer.alloc(32, 0x11), signer],
  });
  expect(() =>
    check({ chain: strongBox.chain, rootsPem: [strongBox.rootPem] })
  ).not.toThrow();
});

test("the 3 pinned Google Hardware Attestation Root CAs match their published SHA-256 fingerprints", () => {
  expect(ANDROID_ATTESTATION_ROOTS).toHaveLength(3);
  const fingerprints = ANDROID_ATTESTATION_ROOTS.map(
    (pem) => new X509Certificate(pem).fingerprint256
  );
  expect(fingerprints).toEqual([
    "CE:DB:1C:B6:DC:89:6A:E5:EC:79:73:48:BC:E9:28:67:53:C2:B3:8E:E7:1C:E0:FB:E3:4A:9A:12:48:80:0D:FC",
    "6D:9D:B4:CE:6C:5C:0B:29:31:66:D0:89:86:E0:57:74:A8:77:6C:EB:52:5D:9E:43:29:52:0D:E1:2B:A4:BC:C0",
    "18:6B:2E:7E:EB:8D:5B:6A:64:4F:B6:CF:26:D0:3F:FE:D2:5C:80:3D:A1:FB:77:91:D7:98:DA:C3:90:C4:AE:28",
  ]);
});

test("default Android signer matches apps/android/release/signer.sha256", () => {
  const expectedHex = readFileSync(
    join(import.meta.dir, "../android/release/signer.sha256"),
    "utf8"
  ).trim();
  expect(DEFAULT_ANDROID_SIGNERS).toHaveLength(1);
  expect(DEFAULT_ANDROID_SIGNERS[0]?.toString("hex")).toBe(expectedHex);
});

/** Builds a self-contained leaf X.509 cert with two identical 1.3.6.1.4.1.11129.2.1.17 extensions signed by a test root. */
function makeDuplicateExtensionChain(): { chain: string[]; rootPem: string } {
  const { privateKey: rootKey, publicKey: rootPub } = generateKeyPairSync(
    "ec",
    { namedCurve: "P-256" }
  );
  const { publicKey: leafPub } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const ecdsaSha256 = derSeq(
    derTlv(0, false, 0x06, Buffer.from("2a8648ce3d040302", "hex"))
  );
  const cn = (name: string) =>
    derSeq(
      derTlv(
        0,
        true,
        0x11,
        derSeq(
          derTlv(0, false, 0x06, Buffer.from("550403", "hex")),
          derTlv(0, false, 0x0c, Buffer.from(name))
        )
      )
    );
  const validity = derSeq(
    derTlv(0, false, 0x17, Buffer.from("250101000000Z")),
    derTlv(0, false, 0x17, Buffer.from("350101000000Z"))
  );
  const signCert = (tbs: Buffer) => {
    const sig = createSign("SHA256").update(tbs).sign(rootKey);
    const bitString = derTlv(
      0,
      false,
      0x03,
      Buffer.concat([Buffer.from([0]), sig])
    );
    return derSeq(tbs, ecdsaSha256, bitString);
  };
  const basicConstraintsCa = derSeq(
    derTlv(0, false, 0x06, Buffer.from("551d13", "hex")),
    derBool(true),
    derOctet(derSeq(derBool(true)))
  );
  const rootTbs = derSeq(
    derCtxExplicit(0, derInt(2)),
    derInt(1),
    ecdsaSha256,
    cn("Dup Test Root"),
    validity,
    cn("Dup Test Root"),
    rootPub.export({ format: "der", type: "spki" }),
    derCtxExplicit(3, derSeq(basicConstraintsCa))
  );
  const rootDer = signCert(rootTbs);
  const rootPem = `-----BEGIN CERTIFICATE-----\n${rootDer.toString("base64")}\n-----END CERTIFICATE-----`;

  const keyDesc = buildKeyDescription(appId, signer, clientDataHash);
  const attExt = derSeq(
    derTlv(0, false, 0x06, Buffer.from("2b06010401d679020111", "hex")),
    derOctet(keyDesc)
  );
  const leafTbs = derSeq(
    derCtxExplicit(0, derInt(2)),
    derInt(2),
    ecdsaSha256,
    cn("Dup Test Root"),
    validity,
    cn("Dup Leaf"),
    leafPub.export({ format: "der", type: "spki" }),
    derCtxExplicit(3, derSeq(attExt, attExt))
  );
  const leafDer = signCert(leafTbs);
  return {
    chain: [leafDer.toString("base64"), rootDer.toString("base64")],
    rootPem,
  };
}

test("relay-android-attestation-rules: each broken Android attestation rule refuses", () => {
  expect(() => check({ rootsPem: ANDROID_ATTESTATION_ROOTS })).toThrow(
    "certificate chain not Google's"
  );
  expect(() => check({ clientDataHash: Buffer.alloc(32) })).toThrow(
    "challenge mismatch"
  );
  expect(() => check({ appId: "com.other.app" })).toThrow(
    "another app's attestation"
  );
  expect(() => check({ signers: [Buffer.alloc(32, 9)] })).toThrow(
    "app signer mismatch"
  );
  expect(() => check({ now: new Date("2099-01-01") })).toThrow(
    "certificate out of date"
  );
  expect(() => check({ now: new Date("2000-01-01") })).toThrow(
    "certificate out of date"
  );

  const bent = (bend: Parameters<typeof makeAndroidAttestation>[3]) => {
    const other = makeAndroidAttestation(appId, signer, clientDataHash, bend);
    return () => check({ chain: other.chain, rootsPem: [other.rootPem] });
  };

  expect(bent({ nonCaIntermediate: true })).toThrow(
    "issuer certificate is not a CA"
  );
  expect(bent({ omitExtension: true })).toThrow(
    "no Android attestation extension"
  );
  const dup = makeDuplicateExtensionChain();
  expect(() => check({ chain: dup.chain, rootsPem: [dup.rootPem] })).toThrow(
    "duplicate Android attestation extension"
  );
  expect(bent({ attestationVersion: 1 })).toThrow(
    "attestation version too old"
  );
  expect(bent({ attestationSecurityLevel: 0 })).toThrow(
    "attestation not hardware-backed"
  );
  expect(bent({ keymasterSecurityLevel: 0 })).toThrow(
    "key not hardware-backed"
  );
  expect(bent({ challenge: Buffer.alloc(32, 7) })).toThrow(
    "challenge mismatch"
  );
  expect(bent({ origin: 2 })).toThrow("key not generated in hardware");
  expect(bent({ origin: null })).toThrow("key not generated in hardware");
  expect(bent({ omitRootOfTrust: true })).toThrow("missing root of trust");
  expect(bent({ verifiedBootKey: Buffer.alloc(0) })).toThrow(
    "device boot not verified and locked"
  );
  expect(bent({ deviceLocked: false })).toThrow(
    "device boot not verified and locked"
  );
  expect(bent({ verifiedBootState: 1 })).toThrow(
    "device boot not verified and locked"
  );
  expect(bent({ omitAppId: true })).toThrow("missing attestationApplicationId");
  expect(bent({ appIdInBoth: true })).toThrow(
    "duplicate attestationApplicationId"
  );
  expect(bent({ packages: [] })).toThrow("attestation app mismatch");
  expect(bent({ packages: [appId, "com.extra.app"] })).toThrow(
    "attestation app mismatch"
  );
  expect(bent({ signers: [Buffer.alloc(32, 3)] })).toThrow(
    "app signer mismatch"
  );
});

test("relay-android-attestation-garbage: malformed chains and adversarial DER fail safely without allocating or looping", () => {
  expect(() => check({ chain: [] })).toThrow(
    "attestation chain length invalid"
  );
  expect(() => check({ chain: made.chain.slice(0, 1) })).toThrow(
    "attestation chain length invalid"
  );
  expect(() => check({ chain: ["not-a-cert", "also-not"] })).toThrow(
    "malformed certificate in chain"
  );
  // Indefinite length (0x80)
  expect(() =>
    parseDerNode(Buffer.from([0x30, 0x80, 0x00, 0x00]), 0, 4)
  ).toThrow("DER indefinite length unsupported");
  // Non-minimal long length (0x81 0x05)
  expect(() =>
    parseDerNode(Buffer.from([0x04, 0x81, 0x05, 1, 2, 3, 4, 5]), 0, 8)
  ).toThrow("DER non-minimal long length");
  // Lying length past buffer end
  expect(() =>
    parseDerNode(Buffer.from([0x04, 0x84, 0x7f, 0xff, 0xff, 0xff]), 0, 6)
  ).toThrow("DER content out of bounds");
  // Non-minimal high tag (< 31 encoded in high-tag form)
  expect(() => parseDerNode(Buffer.from([0xbf, 0x10, 0x00]), 0, 3)).toThrow(
    "DER non-minimal high tag"
  );
  // Depth cap (> 12 nested sequences)
  let nested: Buffer = Buffer.from([0x05, 0x00]);
  for (let i = 0; i < 16; i += 1) {
    nested = derSeq(nested);
  }
  const tooDeep = makeAndroidAttestation(appId, signer, clientDataHash, {
    rawExtension: nested,
  });
  expect(() =>
    check({ chain: tooDeep.chain, rootsPem: [tooDeep.rootPem] })
  ).toThrow();

  // Garbage KeyDescription inside valid cert
  const garbageExt = makeAndroidAttestation(appId, signer, clientDataHash, {
    rawExtension: Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]),
  });
  expect(() =>
    check({ chain: garbageExt.chain, rootsPem: [garbageExt.rootPem] })
  ).toThrow("malformed KeyDescription");
});
