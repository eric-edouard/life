import { createHash, X509Certificate } from "node:crypto";

// The iPhone app's App Attest attestation, checked as Apple's "Validating apps that connect to your server" says: it
// proves an unmodified Life iPhone app on a real Apple device made the key, for this challenge, this Mac and this ACME
// account (`clientDataHash`). The relay's one proof of install before it gives a name.

/** Apple's App Attestation Root CA (apple.com/certificateauthority), SHA-256 1C:B9:82:3B:…:42:C9:32. */
export const APPLE_APP_ATTEST_ROOT = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`;

/** The leaf's nonce extension, 1.2.840.113635.100.8.2, as DER: tag, length, OID. */
const NONCE_OID = Buffer.from("06092a864886f763640802", "hex");
const AAGUID = {
  development: Buffer.from("appattestdevelop"),
  production: Buffer.concat([Buffer.from("appattest"), Buffer.alloc(7)]),
};

export type AttestEnvironment = keyof typeof AAGUID;

const sha256 = (...parts: Uint8Array[]) => {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return hash.digest();
};

/** `clientDataHash` as the phone makes it: sha256(challenge ‖ macId ‖ accountUri), the two text parts as UTF-8. */
export const clientDataHashOf = (
  challenge: Uint8Array,
  macId: string,
  accountUri: string
) => sha256(challenge, Buffer.from(macId), Buffer.from(accountUri));

export interface AttestationCheck {
  /** `TEAMID.bundle id` of the iPhone app. */
  appId: string;
  attestation: Uint8Array;
  clientDataHash: Uint8Array;
  /** The key id the phone got from `generateKey`: sha256 of the key's public point. */
  keyId: Uint8Array;
  now?: Date;
  /** Apple's root unless a test gives its own. */
  rootPem?: string;
}

/** Which App Attest environment made a valid attestation; throws with the first rule it breaks. */
export function verifyAttestation(check: AttestationCheck): AttestEnvironment {
  const { attestation, clientDataHash, keyId, appId } = check;
  const { attStmt, authData, fmt } = (cborOf(attestation) ?? {}) as {
    attStmt?: { x5c?: unknown[] };
    authData?: unknown;
    fmt?: unknown;
  };
  if (fmt !== "apple-appattest") {
    throw new Error("not an App Attest attestation");
  }
  const x5c = attStmt?.x5c ?? [];
  if (
    !(
      Buffer.isBuffer(authData) &&
      authData.length >= 55 &&
      x5c.length >= 2 &&
      x5c.every(Buffer.isBuffer)
    )
  ) {
    throw new Error("attestation incomplete");
  }
  const leaf = appleLeafOf(
    x5c as Buffer[],
    check.rootPem ?? APPLE_APP_ATTEST_ROOT,
    (check.now ?? new Date()).getTime()
  );
  if (!nonceOf(leaf.raw).equals(sha256(authData, clientDataHash))) {
    throw new Error("nonce mismatch");
  }
  const jwk = leaf.publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]);
  if (!sha256(point).equals(keyId)) {
    throw new Error("key id mismatch");
  }
  return environmentOf(authData, appId, keyId);
}

/** The leaf of `[leaf, intermediate]`, once each is issued and signed by the next up to `rootPem`, all in date. */
function appleLeafOf(
  [leafDer, intermediateDer]: Buffer[],
  rootPem: string,
  now: number
) {
  const leaf = new X509Certificate(leafDer as Buffer);
  const intermediate = new X509Certificate(intermediateDer as Buffer);
  const root = new X509Certificate(rootPem);
  for (const [child, parent] of [
    [leaf, intermediate],
    [intermediate, root],
  ] as const) {
    if (!(child.checkIssued(parent) && child.verify(parent.publicKey))) {
      throw new Error("certificate chain not Apple's");
    }
    if (now < Date.parse(child.validFrom) || now > Date.parse(child.validTo)) {
      throw new Error("certificate out of date");
    }
  }
  return leaf;
}

/** The environment `authData` names, once it is this app's, a new key (counter 0), and the key `keyId` names. */
function environmentOf(
  auth: Buffer,
  appId: string,
  keyId: Uint8Array
): AttestEnvironment {
  if (!auth.subarray(0, 32).equals(sha256(Buffer.from(appId)))) {
    throw new Error("another app's attestation");
  }
  if (auth.readUInt32BE(33) !== 0) {
    throw new Error("counter not zero");
  }
  const aaguid = auth.subarray(37, 53);
  const environment = (Object.keys(AAGUID) as AttestEnvironment[]).find((e) =>
    AAGUID[e].equals(aaguid)
  );
  if (!environment) {
    throw new Error("unknown App Attest environment");
  }
  if (!auth.subarray(55, 55 + auth.readUInt16BE(53)).equals(keyId)) {
    throw new Error("credential id mismatch");
  }
  return environment;
}

/** The 32-byte nonce in the leaf's extension: OID, OCTET STRING { SEQUENCE { [1] { OCTET STRING (32) } } }. */
function nonceOf(der: Buffer): Buffer {
  const at = der.indexOf(NONCE_OID);
  // The 32-byte OCTET STRING (04 20) sits a few wrapping headers after the OID.
  const value =
    at < 0 ? -1 : der.indexOf(Buffer.from([4, 32]), at + NONCE_OID.length);
  if (value < 0 || value > at + NONCE_OID.length + 12) {
    throw new Error("no nonce extension");
  }
  return der.subarray(value + 2, value + 34);
}

/** The CBOR an attestation is: maps, arrays, byte and text strings, unsigned and negative integers. */
export function cborOf(bytes: Uint8Array): unknown {
  let at = 0;
  const take = (n: number) => {
    if (at + n > bytes.length) {
      throw new Error("CBOR cut short");
    }
    const part = bytes.subarray(at, at + n);
    at += n;
    return part;
  };
  const lengthOf = (info: number): number => {
    if (info < 24) {
      return info;
    }
    const size = [1, 2, 4][info - 24];
    if (!size) {
      throw new Error("CBOR length unsupported");
    }
    return take(size).reduce((n, b) => n * 256 + b, 0);
  };
  const item = (depth: number): unknown => {
    if (depth > 8) {
      throw new Error("CBOR too deep");
    }
    const head = take(1)[0] ?? 0;
    const major = Math.floor(head / 32);
    const length = lengthOf(head % 32);
    // Every element takes a byte at least: a longer count is a lie, refused before anything is allocated for it.
    if (major >= 4 && length > bytes.length - at) {
      throw new Error("CBOR cut short");
    }
    switch (major) {
      case 0:
        return length;
      case 1:
        return -1 - length;
      case 2:
        return Buffer.from(take(length));
      case 3:
        return new TextDecoder().decode(take(length));
      case 4:
        return Array.from({ length }, () => item(depth + 1));
      case 5:
        return Object.fromEntries(
          Array.from({ length }, () => [
            String(item(depth + 1)),
            item(depth + 1),
          ])
        );
      default:
        throw new Error("CBOR type unsupported");
    }
  };
  return item(0);
}
