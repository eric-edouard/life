import { timingSafeEqual, X509Certificate } from "node:crypto";

import { ANDROID_ATTESTATION_ROOTS } from "./android-attest-roots";

export { ANDROID_ATTESTATION_ROOTS } from "./android-attest-roots";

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
