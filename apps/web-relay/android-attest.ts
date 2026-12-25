import { timingSafeEqual, X509Certificate } from "node:crypto";

// Android Keystore hardware-backed Key Attestation verifier (zero external dependencies): proves an unmodified Life
// Android app on a locked, Verified-boot hardware-backed Android device generated the key for this challenge, Mac, and
// ACME account (`clientDataHash`). No Play Integrity or Google runtime call: verified offline against Google's pinned
// Hardware Attestation Root CAs (`https://android.googleapis.com/attestation/root`).

/** Default Android package id (`apps/android/app/build.gradle.kts`). */
export const DEFAULT_ANDROID_APP_ID = "com.ericedouard.life";

/** Default release signing certificate SHA-256 (`apps/android/release/signer.sha256`). */
export const DEFAULT_ANDROID_SIGNER_SHA256 =
  "b261c7e9c1671a00100fb3f6e12496206be703954ed5ab6c1d8efea3362057a4";

export const DEFAULT_ANDROID_SIGNERS: readonly Buffer[] = [
  Buffer.from(DEFAULT_ANDROID_SIGNER_SHA256, "hex"),
];

/**
 * Pinned Google Hardware Attestation Root CAs (`https://android.googleapis.com/attestation/root`):
 * 1. Legacy factory RSA-4096 (`serialNumber=f92009e853b6b045`)
 * 2. RKP EC P-384 (`CN=Key Attestation CA1`)
 * 3. PQC ML-DSA-87 (`CN=PQC Key Attestation CA1`)
 */
export const ANDROID_ATTESTATION_ROOTS: readonly string[] = [
  `-----BEGIN CERTIFICATE-----
MIIFHDCCAwSgAwIBAgIJAPHBcqaZ6vUdMA0GCSqGSIb3DQEBCwUAMBsxGTAXBgNV
BAUTEGY5MjAwOWU4NTNiNmIwNDUwHhcNMjIwMzIwMTgwNzQ4WhcNNDIwMzE1MTgw
NzQ4WjAbMRkwFwYDVQQFExBmOTIwMDllODUzYjZiMDQ1MIICIjANBgkqhkiG9w0B
AQEFAAOCAg8AMIICCgKCAgEAr7bHgiuxpwHsK7Qui8xUFmOr75gvMsd/dTEDDJdS
Sxtf6An7xyqpRR90PL2abxM1dEqlXnf2tqw1Ne4Xwl5jlRfdnJLmN0pTy/4lj4/7
tv0Sk3iiKkypnEUtR6WfMgH0QZfKHM1+di+y9TFRtv6y//0rb+T+W8a9nsNL/ggj
nar86461qO0rOs2cXjp3kOG1FEJ5MVmFmBGtnrKpa73XpXyTqRxB/M0n1n/W9nGq
C4FSYa04T6N5RIZGBN2z2MT5IKGbFlbC8UrW0DxW7AYImQQcHtGl/m00QLVWutHQ
oVJYnFPlXTcHYvASLu+RhhsbDmxMgJJ0mcDpvsC4PjvB+TxywElgS70vE0XmLD+O
JtvsBslHZvPBKCOdT0MS+tgSOIfga+z1Z1g7+DVagf7quvmag8jfPioyKvxnK/Eg
sTUVi2ghzq8wm27ud/mIM7AY2qEORR8Go3TVB4HzWQgpZrt3i5MIlCaY504LzSRi
igHCzAPlHws+W0rB5N+er5/2pJKnfBSDiCiFAVtCLOZ7gLiMm0jhO2B6tUXHI/+M
RPjy02i59lINMRRev56GKtcd9qO/0kUJWdZTdA2XoS82ixPvZtXQpUpuL12ab+9E
aDK8Z4RHJYYfCT3Q5vNAXaiWQ+8PTWm2QgBR/bkwSWc+NpUFgNPN9PvQi8WEg5Um
AGMCAwEAAaNjMGEwHQYDVR0OBBYEFDZh4QB8iAUJUYtEbEf/GkzJ6k8SMB8GA1Ud
IwQYMBaAFDZh4QB8iAUJUYtEbEf/GkzJ6k8SMA8GA1UdEwEB/wQFMAMBAf8wDgYD
VR0PAQH/BAQDAgIEMA0GCSqGSIb3DQEBCwUAA4ICAQB8cMqTllHc8U+qCrOlg3H7
174lmaCsbo/bJ0C17JEgMLb4kvrqsXZs01U3mB/qABg/1t5Pd5AORHARs1hhqGIC
W/nKMav574f9rZN4PC2ZlufGXb7sIdJpGiO9ctRhiLuYuly10JccUZGEHpHSYM2G
tkgYbZba6lsCPYAAP83cyDV+1aOkTf1RCp/lM0PKvmxYN10RYsK631jrleGdcdkx
oSK//mSQbgcWnmAEZrzHoF1/0gso1HZgIn0YLzVhLSA/iXCX4QT2h3J5z3znluKG
1nv8NQdxei2DIIhASWfu804CA96cQKTTlaae2fweqXjdN1/v2nqOhngNyz1361mF
mr4XmaKH/ItTwOe72NI9ZcwS1lVaCvsIkTDCEXdm9rCNPAY10iTunIHFXRh+7KPz
lHGewCq/8TOohBRn0/NNfh7uRslOSZ/xKbN9tMBtw37Z8d2vvnXq/YWdsm1+JLVw
n6yYD/yacNJBlwpddla8eaVMjsF6nBnIgQOf9zKSe06nSTqvgwUHosgOECZJZ1Eu
zbH4yswbt02tKtKEFhx+v+OTge/06V+jGsqTWLsfrOCNLuA8H++z+pUENmpqnnHo
vaI47gC+TNpkgYGkkBT6B/m/U01BuOBBTzhIlMEZq9qkDWuM2cA5kW5V3FJUcfHn
w1IdYIg2Wxg7yHcQZemFQg==
-----END CERTIFICATE-----`,
  `-----BEGIN CERTIFICATE-----
MIICIjCCAaigAwIBAgIRAISp0Cl7DrWK5/8OgN52BgUwCgYIKoZIzj0EAwMwUjEc
MBoGA1UEAwwTS2V5IEF0dGVzdGF0aW9uIENBMTEQMA4GA1UECwwHQW5kcm9pZDET
MBEGA1UECgwKR29vZ2xlIExMQzELMAkGA1UEBhMCVVMwHhcNMjUwNzE3MjIzMjE4
WhcNMzUwNzE1MjIzMjE4WjBSMRwwGgYDVQQDDBNLZXkgQXR0ZXN0YXRpb24gQ0Ex
MRAwDgYDVQQLDAdBbmRyb2lkMRMwEQYDVQQKDApHb29nbGUgTExDMQswCQYDVQQG
EwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABCPaI3FO3z5bBQo8cuiEas4HjqCt
G/mLFfRT0MsIssPBEEU5Cfbt6sH5yOAxqEi5QagpU1yX4HwnGb7OtBYpDTB57uH5
Eczm34A5FNijV3s0/f0UPl7zbJcTx6xwqMIRq6NCMEAwDwYDVR0TAQH/BAUwAwEB
/zAOBgNVHQ8BAf8EBAMCAQYwHQYDVR0OBBYEFFIyuyz7RkOb3NaBqQ5lZuA0QepA
MAoGCCqGSM49BAMDA2gAMGUCMETfjPO/HwqReR2CS7p0ZWoD/LHs6hDi422opifH
EUaYLxwGlT9SLdjkVpz0UUOR5wIxAIoGyxGKRHVTpqpGRFiJtQEOOTp/+s1GcxeY
uR2zh/80lQyu9vAFCj6E4AXc+osmRg==
-----END CERTIFICATE-----`,
  `-----BEGIN CERTIFICATE-----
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
-----END CERTIFICATE-----`,
];

/** Android Key Attestation extension OID 1.3.6.1.4.1.11129.2.1.17 (raw content bytes without tag/length). */
const KEY_ATTESTATION_OID = Buffer.from("2b06010401d679020111", "hex");

const MAX_DER_DEPTH = 12;
const TAG_BOOLEAN = 0x01;
const TAG_INTEGER = 0x02;
const TAG_OCTET_STRING = 0x04;
const TAG_OID = 0x06;
const TAG_ENUMERATED = 0x0a;
const TAG_SEQUENCE = 0x10;
const TAG_SET = 0x11;

const CLASS_UNIVERSAL = 0;
const CLASS_CONTEXT = 2;

const TAG_ORIGIN = 702;
const TAG_ROOT_OF_TRUST = 704;
const TAG_ATTESTATION_APP_ID = 709;

export interface AndroidAttestationCheck {
  /** Allowed Android package name (`DEFAULT_ANDROID_APP_ID` when omitted). */
  appId?: string;
  /** Base64-encoded DER X.509 certificate chain `[leaf, ...intermediates, optionalRoot]`. */
  chain: readonly string[];
  /** `sha256(challenge || utf8(macId) || utf8(accountUri))`, 32 bytes. */
  clientDataHash: Uint8Array;
  now?: Date;
  /** Pinned root CA PEMs (`ANDROID_ATTESTATION_ROOTS` unless a test overrides). */
  rootsPem?: readonly string[];
  /** Allowed 32-byte APK signing certificate SHA-256 digests (`DEFAULT_ANDROID_SIGNERS` when omitted). */
  signers?: readonly Uint8Array[];
}

export interface DerNode {
  constructed: boolean;
  contentEnd: number;
  contentStart: number;
  nextOffset: number;
  tagClass: number;
  tagNumber: number;
}

function byteAt(buf: Uint8Array, offset: number, errorMessage: string): number {
  const byte = buf[offset];
  if (byte === undefined) {
    throw new Error(errorMessage);
  }
  return byte;
}

/** Strict bounded DER ASN.1 TLV reader: definite minimal lengths, high-tag-number VLQ, depth cap <= 12. */
export function parseDerNode(
  buf: Uint8Array,
  start: number,
  end: number,
  depth = 0
): DerNode {
  if (depth > MAX_DER_DEPTH) {
    throw new Error("DER too deep");
  }
  if (start >= end) {
    throw new Error("DER cut short");
  }
  let pos = start;
  const first = byteAt(buf, pos++, "DER cut short");
  const tagClass = Math.floor(first / 64) % 4;
  const constructed = first % 64 >= 32;
  let tagNumber = first % 32;
  if (tagNumber === 0x1f) {
    tagNumber = 0;
    for (let count = 0; count <= 4; count += 1) {
      if (pos >= end) {
        throw new Error("DER tag cut short");
      }
      const byte = byteAt(buf, pos++, "DER tag cut short");
      if (count === 0 && byte === 0x80) {
        throw new Error("DER non-minimal tag");
      }
      if (count === 4) {
        throw new Error("DER tag too large");
      }
      tagNumber = tagNumber * 128 + (byte % 128);
      if (byte < 128) {
        break;
      }
    }
    if (tagNumber < 31) {
      throw new Error("DER non-minimal high tag");
    }
  }
  if (pos >= end) {
    throw new Error("DER length cut short");
  }
  const lenByte = byteAt(buf, pos++, "DER length cut short");
  let length: number;
  if (lenByte < 128) {
    length = lenByte;
  } else {
    const numBytes = lenByte - 128;
    if (numBytes === 0) {
      throw new Error("DER indefinite length unsupported");
    }
    if (numBytes > 4 || pos + numBytes > end) {
      throw new Error("DER length invalid");
    }
    if (buf[pos] === 0) {
      throw new Error("DER non-minimal length");
    }
    length = 0;
    for (let i = 0; i < numBytes; i += 1) {
      length = length * 256 + byteAt(buf, pos++, "DER length invalid");
    }
    if (length < 128) {
      throw new Error("DER non-minimal long length");
    }
  }
  const contentStart = pos;
  const contentEnd = contentStart + length;
  if (contentEnd > end || contentEnd < contentStart) {
    throw new Error("DER content out of bounds");
  }
  return {
    constructed,
    contentEnd,
    contentStart,
    nextOffset: contentEnd,
    tagClass,
    tagNumber,
  };
}

function parseDerChildren(
  buf: Uint8Array,
  start: number,
  end: number,
  depth: number
): DerNode[] {
  if (depth > MAX_DER_DEPTH) {
    throw new Error("DER too deep");
  }
  const children: DerNode[] = [];
  let pos = start;
  while (pos < end) {
    const node = parseDerNode(buf, pos, end, depth);
    children.push(node);
    pos = node.nextOffset;
  }
  if (pos !== end) {
    throw new Error("DER trailing bytes");
  }
  return children;
}

function parseSingleDer(buf: Uint8Array, depth = 0): DerNode {
  const node = parseDerNode(buf, 0, buf.length, depth);
  if (node.nextOffset !== buf.length) {
    throw new Error("DER trailing bytes");
  }
  return node;
}

function expectUniversal(
  node: DerNode,
  tag: number,
  constructed: boolean
): DerNode {
  if (
    node.tagClass !== CLASS_UNIVERSAL ||
    node.tagNumber !== tag ||
    node.constructed !== constructed
  ) {
    throw new Error("DER unexpected tag");
  }
  return node;
}

function readInteger(
  buf: Uint8Array,
  node: DerNode,
  tag = TAG_INTEGER
): number {
  expectUniversal(node, tag, false);
  const len = node.contentEnd - node.contentStart;
  if (len === 0 || len > 6) {
    throw new Error("DER integer invalid");
  }
  const first = byteAt(buf, node.contentStart, "DER integer invalid");
  if (len > 1) {
    const second = byteAt(buf, node.contentStart + 1, "DER integer invalid");
    if ((first === 0x00 && second < 128) || (first === 0xff && second >= 128)) {
      throw new Error("DER non-minimal integer");
    }
  }
  let value = first >= 128 ? first - 256 : first;
  for (let i = node.contentStart + 1; i < node.contentEnd; i += 1) {
    value = value * 256 + byteAt(buf, i, "DER integer invalid");
  }
  return value;
}

function readBoolean(buf: Uint8Array, node: DerNode): boolean {
  expectUniversal(node, TAG_BOOLEAN, false);
  if (node.contentEnd - node.contentStart !== 1) {
    throw new Error("DER boolean invalid");
  }
  const val = byteAt(buf, node.contentStart, "DER boolean invalid");
  if (val !== 0x00 && val !== 0xff) {
    throw new Error("DER boolean non-canonical");
  }
  return val === 0xff;
}

function readOctetString(buf: Uint8Array, node: DerNode): Buffer {
  expectUniversal(node, TAG_OCTET_STRING, false);
  return Buffer.from(buf.subarray(node.contentStart, node.contentEnd));
}

function readOid(buf: Uint8Array, node: DerNode): Buffer {
  expectUniversal(node, TAG_OID, false);
  if (node.contentEnd <= node.contentStart) {
    throw new Error("DER empty OID");
  }
  return Buffer.from(buf.subarray(node.contentStart, node.contentEnd));
}

/** Extracts the single Android Key Attestation extension payload via strict X.509 DER parsing (never `indexOf`). */
function attestationExtensionOf(leafDer: Buffer): Buffer {
  const cert = expectUniversal(parseSingleDer(leafDer, 0), TAG_SEQUENCE, true);
  const certFields = parseDerChildren(
    leafDer,
    cert.contentStart,
    cert.contentEnd,
    1
  );
  const [tbsNode] = certFields;
  if (certFields.length !== 3 || !tbsNode) {
    throw new Error("malformed X.509 certificate");
  }
  const tbs = expectUniversal(tbsNode, TAG_SEQUENCE, true);
  const tbsFields = parseDerChildren(
    leafDer,
    tbs.contentStart,
    tbs.contentEnd,
    2
  );
  const extWrapper = tbsFields.find(
    (n) => n.tagClass === CLASS_CONTEXT && n.constructed && n.tagNumber === 3
  );
  if (!extWrapper) {
    throw new Error("no Android attestation extension");
  }
  const wrapperChildren = parseDerChildren(
    leafDer,
    extWrapper.contentStart,
    extWrapper.contentEnd,
    3
  );
  const [extSeqNode] = wrapperChildren;
  if (wrapperChildren.length !== 1 || !extSeqNode) {
    throw new Error("malformed X.509 extensions");
  }
  const extSeq = expectUniversal(extSeqNode, TAG_SEQUENCE, true);
  const extensions = parseDerChildren(
    leafDer,
    extSeq.contentStart,
    extSeq.contentEnd,
    4
  );

  let found: Buffer | undefined;
  for (const ext of extensions) {
    expectUniversal(ext, TAG_SEQUENCE, true);
    const fields = parseDerChildren(
      leafDer,
      ext.contentStart,
      ext.contentEnd,
      5
    );
    const [oidNode, secondNode, thirdNode] = fields;
    if (fields.length < 2 || fields.length > 3 || !oidNode || !secondNode) {
      throw new Error("malformed X.509 extension");
    }
    const oid = readOid(leafDer, oidNode);
    if (!oid.equals(KEY_ATTESTATION_OID)) {
      continue;
    }
    if (found !== undefined) {
      throw new Error("duplicate Android attestation extension");
    }
    let valueField = secondNode;
    if (thirdNode !== undefined) {
      readBoolean(leafDer, secondNode);
      valueField = thirdNode;
    }
    found = readOctetString(leafDer, valueField);
  }
  if (!found) {
    throw new Error("no Android attestation extension");
  }
  return found;
}

function safeIssuedAndVerified(
  child: X509Certificate,
  parent: X509Certificate
): boolean {
  try {
    return child.checkIssued(parent) && child.verify(parent.publicKey);
  } catch {
    return false;
  }
}

function checkInDate(cert: X509Certificate, nowMs: number): void {
  const from = Date.parse(cert.validFrom);
  const to = Date.parse(cert.validTo);
  if (Number.isNaN(from) || Number.isNaN(to) || nowMs < from || nowMs > to) {
    throw new Error("certificate out of date");
  }
}

/** Verifies `[leaf, ...intermediates, optionalRoot]` against pinned Google Hardware Attestation Root CAs. */
function androidLeafOf(
  chainB64: readonly string[],
  rootsPem: readonly string[],
  nowMs: number
): X509Certificate {
  if (chainB64.length < 2 || chainB64.length > 6) {
    throw new Error("attestation chain length invalid");
  }
  const certs = chainB64.map((entry) => {
    const der = Buffer.from(entry, "base64");
    if (der.length === 0) {
      throw new Error("empty certificate in chain");
    }
    try {
      return new X509Certificate(der);
    } catch {
      throw new Error("malformed certificate in chain");
    }
  });
  const roots = rootsPem.map((pem) => new X509Certificate(pem));
  const leaf = certs[0];
  const last = certs.at(-1);
  if (!leaf || !last) {
    throw new Error("attestation chain length invalid");
  }
  const includedRoot = roots.find((r) => last.raw.equals(r.raw));

  const links: [X509Certificate, X509Certificate][] = [];
  for (let i = 0; i < certs.length - 1; i += 1) {
    const child = certs[i];
    const parent = certs[i + 1];
    if (!child || !parent) {
      throw new Error("attestation chain length invalid");
    }
    links.push([child, parent]);
  }
  let anchor: X509Certificate;
  if (includedRoot) {
    anchor = includedRoot;
  } else {
    const matchedRoot = roots.find(
      (r) => r.ca && safeIssuedAndVerified(last, r)
    );
    if (!matchedRoot) {
      throw new Error("certificate chain not Google's");
    }
    anchor = matchedRoot;
    links.push([last, anchor]);
  }

  for (const [child, parent] of links) {
    if (!parent.ca) {
      throw new Error("issuer certificate is not a CA");
    }
    if (!safeIssuedAndVerified(child, parent)) {
      throw new Error("certificate chain not Google's");
    }
    checkInDate(child, nowMs);
  }
  checkInDate(anchor, nowMs);
  return leaf;
}

/** Parses an `AuthorizationList` (`SEQUENCE` of context-specific constructed explicit tags) into `tag -> inner DerNode`. */
function parseAuthorizationList(
  buf: Uint8Array,
  listNode: DerNode,
  depth: number
): Map<number, DerNode> {
  expectUniversal(listNode, TAG_SEQUENCE, true);
  const entries = parseDerChildren(
    buf,
    listNode.contentStart,
    listNode.contentEnd,
    depth
  );
  const map = new Map<number, DerNode>();
  for (const entry of entries) {
    if (entry.tagClass !== CLASS_CONTEXT || !entry.constructed) {
      throw new Error("malformed authorization list entry");
    }
    if (map.has(entry.tagNumber)) {
      throw new Error(`duplicate authorization tag ${entry.tagNumber}`);
    }
    const inner = parseDerChildren(
      buf,
      entry.contentStart,
      entry.contentEnd,
      depth + 1
    );
    const [innerNode] = inner;
    if (inner.length !== 1 || !innerNode) {
      throw new Error(`malformed authorization tag ${entry.tagNumber}`);
    }
    map.set(entry.tagNumber, innerNode);
  }
  return map;
}

function verifyRootOfTrust(buf: Uint8Array, node: DerNode): void {
  expectUniversal(node, TAG_SEQUENCE, true);
  const fields = parseDerChildren(buf, node.contentStart, node.contentEnd, 4);
  const [bootKeyNode, lockedNode, bootStateNode, bootHashNode] = fields;
  if (
    fields.length < 3 ||
    fields.length > 4 ||
    !bootKeyNode ||
    !lockedNode ||
    !bootStateNode
  ) {
    throw new Error("malformed root of trust");
  }
  const verifiedBootKey = readOctetString(buf, bootKeyNode);
  const deviceLocked = readBoolean(buf, lockedNode);
  const verifiedBootState = readInteger(buf, bootStateNode, TAG_ENUMERATED);
  if (bootHashNode !== undefined) {
    readOctetString(buf, bootHashNode);
  }
  if (
    verifiedBootKey.length === 0 ||
    !deviceLocked ||
    verifiedBootState !== 0
  ) {
    throw new Error("device boot not verified and locked");
  }
}

function verifyApplicationId(
  rawAppId: Buffer,
  expectedPackage: string,
  allowedSigners: readonly Uint8Array[]
): void {
  if (allowedSigners.length === 0) {
    throw new Error("no allowed Android signers");
  }
  const seq = expectUniversal(parseSingleDer(rawAppId, 0), TAG_SEQUENCE, true);
  const fields = parseDerChildren(
    rawAppId,
    seq.contentStart,
    seq.contentEnd,
    1
  );
  const [pkgSetNode, sigSetNode] = fields;
  if (fields.length !== 2 || !pkgSetNode || !sigSetNode) {
    throw new Error("malformed attestationApplicationId");
  }
  const pkgSet = expectUniversal(pkgSetNode, TAG_SET, true);
  const pkgInfos = parseDerChildren(
    rawAppId,
    pkgSet.contentStart,
    pkgSet.contentEnd,
    2
  );
  const [pkgInfoNode] = pkgInfos;
  if (pkgInfos.length !== 1 || !pkgInfoNode) {
    throw new Error("attestation app mismatch");
  }
  const pkgInfo = expectUniversal(pkgInfoNode, TAG_SEQUENCE, true);
  const pkgFields = parseDerChildren(
    rawAppId,
    pkgInfo.contentStart,
    pkgInfo.contentEnd,
    3
  );
  const [pkgNameNode, pkgVersionNode] = pkgFields;
  if (pkgFields.length !== 2 || !pkgNameNode || !pkgVersionNode) {
    throw new Error("malformed attestationPackageInfo");
  }
  const packageName = readOctetString(rawAppId, pkgNameNode).toString("utf8");
  readInteger(rawAppId, pkgVersionNode);
  if (packageName !== expectedPackage) {
    throw new Error("another app's attestation");
  }

  const sigSet = expectUniversal(sigSetNode, TAG_SET, true);
  const sigNodes = parseDerChildren(
    rawAppId,
    sigSet.contentStart,
    sigSet.contentEnd,
    2
  );
  const digests = sigNodes.map((n) => readOctetString(rawAppId, n));
  const signerMatched = digests.some(
    (d) =>
      d.length === 32 &&
      allowedSigners.some(
        (allowed) => allowed.length === 32 && timingSafeEqual(d, allowed)
      )
  );
  if (!signerMatched) {
    throw new Error("app signer mismatch");
  }
}

/** Throws with the first rule an Android Key Attestation breaks; returns once valid. */
export function verifyAndroidAttestation(check: AndroidAttestationCheck): void {
  const leaf = androidLeafOf(
    check.chain,
    check.rootsPem ?? ANDROID_ATTESTATION_ROOTS,
    (check.now ?? new Date()).getTime()
  );
  const extBytes = attestationExtensionOf(leaf.raw);
  const desc = expectUniversal(parseSingleDer(extBytes, 0), TAG_SEQUENCE, true);
  const fields = parseDerChildren(
    extBytes,
    desc.contentStart,
    desc.contentEnd,
    1
  );
  const [
    attestationVersionNode,
    attestationSecLevelNode,
    keymasterVersionNode,
    keymasterSecLevelNode,
    challengeNode,
    uniqueIdNode,
    swEnforcedNode,
    teeEnforcedNode,
  ] = fields;
  if (
    fields.length !== 8 ||
    !attestationVersionNode ||
    !attestationSecLevelNode ||
    !keymasterVersionNode ||
    !keymasterSecLevelNode ||
    !challengeNode ||
    !uniqueIdNode ||
    !swEnforcedNode ||
    !teeEnforcedNode
  ) {
    throw new Error("malformed KeyDescription");
  }

  const attestationVersion = readInteger(extBytes, attestationVersionNode);
  if (attestationVersion < 2) {
    throw new Error("attestation version too old");
  }
  const attestationSecurityLevel = readInteger(
    extBytes,
    attestationSecLevelNode,
    TAG_ENUMERATED
  );
  if (attestationSecurityLevel !== 1 && attestationSecurityLevel !== 2) {
    throw new Error("attestation not hardware-backed");
  }
  readInteger(extBytes, keymasterVersionNode); // keymasterVersion
  const keymasterSecurityLevel = readInteger(
    extBytes,
    keymasterSecLevelNode,
    TAG_ENUMERATED
  );
  if (keymasterSecurityLevel !== 1 && keymasterSecurityLevel !== 2) {
    throw new Error("key not hardware-backed");
  }

  const challenge = readOctetString(extBytes, challengeNode);
  if (
    challenge.length !== 32 ||
    check.clientDataHash.length !== 32 ||
    !timingSafeEqual(challenge, check.clientDataHash)
  ) {
    throw new Error("challenge mismatch");
  }
  readOctetString(extBytes, uniqueIdNode); // uniqueId

  const swEnforced = parseAuthorizationList(extBytes, swEnforcedNode, 2);
  const teeEnforced = parseAuthorizationList(extBytes, teeEnforcedNode, 2);

  const originNode = teeEnforced.get(TAG_ORIGIN);
  if (!originNode || readInteger(extBytes, originNode) !== 0) {
    throw new Error("key not generated in hardware");
  }

  const rotNode = teeEnforced.get(TAG_ROOT_OF_TRUST);
  if (!rotNode) {
    throw new Error("missing root of trust");
  }
  verifyRootOfTrust(extBytes, rotNode);

  const teeAppId = teeEnforced.get(TAG_ATTESTATION_APP_ID);
  const swAppId = swEnforced.get(TAG_ATTESTATION_APP_ID);
  if (teeAppId && swAppId) {
    throw new Error("duplicate attestationApplicationId");
  }
  const appIdNode = teeAppId ?? swAppId;
  if (!appIdNode) {
    throw new Error("missing attestationApplicationId");
  }
  verifyApplicationId(
    readOctetString(extBytes, appIdNode),
    check.appId ?? DEFAULT_ANDROID_APP_ID,
    check.signers ?? DEFAULT_ANDROID_SIGNERS
  );
}
