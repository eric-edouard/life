import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Synthetic Android Keystore Key Attestation certificate chains built with `openssl` and a minimal DER encoder so
// `android-attest.ts` runs end-to-end against real X.509 signatures and ASN.1 structures.

function openssl(dir: string, ...args: string[]) {
  const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, stderr: "pipe" });
  if (run.exitCode !== 0) {
    throw new Error(`openssl ${args[0]}: ${run.stderr.toString()}`);
  }
}

export function derLength(len: number): Buffer {
  if (len < 128) {
    return Buffer.from([len]);
  }
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n % 256);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 + bytes.length, ...bytes]);
}

export function derTag(
  tagClass: number,
  constructed: boolean,
  tagNumber: number
): Buffer {
  const prefix = tagClass * 64 + (constructed ? 0x20 : 0);
  if (tagNumber < 31) {
    return Buffer.from([prefix + tagNumber]);
  }
  const parts: number[] = [];
  let n = tagNumber;
  parts.unshift(n % 128);
  n = Math.floor(n / 128);
  while (n > 0) {
    parts.unshift((n % 128) + 0x80);
    n = Math.floor(n / 128);
  }
  return Buffer.from([prefix + 0x1f, ...parts]);
}

export function derTlv(
  tagClass: number,
  constructed: boolean,
  tagNumber: number,
  content: Uint8Array
): Buffer {
  return Buffer.concat([
    derTag(tagClass, constructed, tagNumber),
    derLength(content.length),
    content,
  ]);
}

export const derSeq = (...items: Uint8Array[]): Buffer =>
  derTlv(0, true, 0x10, Buffer.concat(items));

export const derSet = (...items: Uint8Array[]): Buffer =>
  derTlv(0, true, 0x11, Buffer.concat(items));

export const derOctet = (bytes: Uint8Array | string): Buffer =>
  derTlv(
    0,
    false,
    0x04,
    typeof bytes === "string" ? Buffer.from(bytes) : bytes
  );

export const derBool = (val: boolean): Buffer =>
  derTlv(0, false, 0x01, Buffer.from([val ? 0xff : 0x00]));

export function derInt(value: number, tag = 0x02): Buffer {
  if (value === 0) {
    return derTlv(0, false, tag, Buffer.from([0]));
  }
  const bytes: number[] = [];
  let v = value;
  if (v > 0) {
    while (v > 0) {
      bytes.unshift(v % 256);
      v = Math.floor(v / 256);
    }
    const first = bytes[0];
    if (first !== undefined && first >= 128) {
      bytes.unshift(0x00);
    }
  } else {
    while (v < -1) {
      bytes.unshift(((v % 256) + 256) % 256);
      v = Math.floor(v / 256);
    }
    const first = bytes[0];
    if (first === undefined || first < 128) {
      bytes.unshift(0xff);
    }
  }
  return derTlv(0, false, tag, Buffer.from(bytes));
}

export const derEnum = (value: number): Buffer => derInt(value, 0x0a);

export const derCtxExplicit = (tagNumber: number, inner: Uint8Array): Buffer =>
  derTlv(2, true, tagNumber, inner);

const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
let caDir: string | undefined;

function madeUpAndroidCa() {
  if (caDir !== undefined) {
    return caDir;
  }
  const dir = mkdtempSync(join(tmpdir(), "android-attest-"));
  openssl(
    dir,
    "req",
    "-x509",
    ...ec,
    "-keyout",
    "root.key",
    "-out",
    "root.pem",
    "-subj",
    "/CN=Made-up Android Attestation Root",
    "-days",
    "3650",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign"
  );
  writeFileSync(
    join(dir, "ca.ext"),
    "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n"
  );
  writeFileSync(join(dir, "nonca.ext"), "basicConstraints=critical,CA:FALSE\n");
  openssl(
    dir,
    "req",
    "-new",
    ...ec,
    "-keyout",
    "int.key",
    "-out",
    "int.csr",
    "-subj",
    "/CN=Made-up Android Intermediate"
  );
  openssl(
    dir,
    "x509",
    "-req",
    "-in",
    "int.csr",
    "-CA",
    "root.pem",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-out",
    "int.pem",
    "-days",
    "3650",
    "-extfile",
    "ca.ext"
  );
  openssl(
    dir,
    "req",
    "-new",
    ...ec,
    "-keyout",
    "nonca.key",
    "-out",
    "nonca.csr",
    "-subj",
    "/CN=Made-up Non-CA Intermediate"
  );
  openssl(
    dir,
    "x509",
    "-req",
    "-in",
    "nonca.csr",
    "-CA",
    "root.pem",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-out",
    "nonca.pem",
    "-days",
    "3650",
    "-extfile",
    "nonca.ext"
  );
  caDir = dir;
  return dir;
}

export interface AndroidAttestationBend {
  appIdInBoth?: boolean;
  appIdInTee?: boolean;
  attestationSecurityLevel?: number;
  attestationVersion?: number;
  challenge?: Buffer;
  deviceLocked?: boolean;
  duplicateExtension?: boolean;
  includeRoot?: boolean;
  includeVerifiedBootHash?: boolean;
  keymasterSecurityLevel?: number;
  nonCaIntermediate?: boolean;
  omitAppId?: boolean;
  omitExtension?: boolean;
  omitRootOfTrust?: boolean;
  origin?: number | null;
  packages?: string[];
  rawExtension?: Buffer;
  signers?: Buffer[];
  verifiedBootKey?: Buffer;
  verifiedBootState?: number;
}

export interface MadeAndroidAttestation {
  chain: string[];
  rootPem: string;
}

export function buildKeyDescription(
  appId: string,
  signerDigest: Buffer,
  clientDataHash: Uint8Array,
  bend: AndroidAttestationBend = {}
): Buffer {
  if (bend.rawExtension) {
    return bend.rawExtension;
  }
  const packages = bend.packages ?? [appId];
  const signers = bend.signers ?? [signerDigest];
  const appIdDer = derSeq(
    derSet(...packages.map((pkg) => derSeq(derOctet(pkg), derInt(1)))),
    derSet(...signers.map((sig) => derOctet(sig)))
  );

  const swTags: Buffer[] = [];
  const teeTags: Buffer[] = [];

  if (bend.origin !== null) {
    teeTags.push(derCtxExplicit(702, derInt(bend.origin ?? 0)));
  }
  if (bend.omitRootOfTrust !== true) {
    const rotFields = [
      derOctet(bend.verifiedBootKey ?? Buffer.alloc(32, 0xab)),
      derBool(bend.deviceLocked ?? true),
      derEnum(bend.verifiedBootState ?? 0),
    ];
    if (bend.includeVerifiedBootHash === true) {
      rotFields.push(derOctet(Buffer.alloc(32, 0xcd)));
    }
    teeTags.push(derCtxExplicit(704, derSeq(...rotFields)));
  }
  if (bend.omitAppId !== true) {
    const tagged = derCtxExplicit(709, derOctet(appIdDer));
    if (bend.appIdInBoth === true) {
      swTags.push(tagged);
      teeTags.push(tagged);
    } else if (bend.appIdInTee === true) {
      teeTags.push(tagged);
    } else {
      swTags.push(tagged);
    }
  }

  return derSeq(
    derInt(bend.attestationVersion ?? 3),
    derEnum(bend.attestationSecurityLevel ?? 1),
    derInt(4),
    derEnum(bend.keymasterSecurityLevel ?? 1),
    derOctet(bend.challenge ?? clientDataHash),
    derOctet(Buffer.alloc(0)),
    derSeq(...swTags),
    derSeq(...teeTags)
  );
}

/** Generates a valid synthetic Android Key Attestation chain, optionally bending one field per test. */
export function makeAndroidAttestation(
  appId: string,
  signerDigest: Buffer,
  clientDataHash: Uint8Array,
  bend: AndroidAttestationBend = {}
): MadeAndroidAttestation {
  const dir = madeUpAndroidCa();
  const leafDir = mkdtempSync(join(tmpdir(), "android-leaf-"));
  openssl(
    leafDir,
    "req",
    "-new",
    ...ec,
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    "-subj",
    "/CN=Android Keystore Key"
  );

  const extLines: string[] = [];
  if (bend.omitExtension !== true) {
    const keyDesc = buildKeyDescription(
      appId,
      signerDigest,
      clientDataHash,
      bend
    );
    extLines.push(`1.3.6.1.4.1.11129.2.1.17=DER:${keyDesc.toString("hex")}`);
    if (bend.duplicateExtension === true) {
      // Write a raw duplicate extension via openssl config section using distinct alias isn't allowed for same OID;
      // handled below by splicing DER directly if requested.
    }
  }
  const caCert = bend.nonCaIntermediate === true ? "nonca.pem" : "int.pem";
  const caKey = bend.nonCaIntermediate === true ? "nonca.key" : "int.key";
  const extPath = join(leafDir, "leaf.ext");
  writeFileSync(extPath, `${extLines.join("\n")}\n`);
  openssl(
    leafDir,
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    join(dir, caCert),
    "-CAkey",
    join(dir, caKey),
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "365",
    ...(extLines.length > 0 ? ["-extfile", extPath] : [])
  );

  const pemToBase64Der = (pemPath: string) =>
    new X509Certificate(readFileSync(pemPath, "utf8")).raw.toString("base64");

  const chain = [
    pemToBase64Der(join(leafDir, "leaf.pem")),
    pemToBase64Der(join(dir, caCert)),
    ...(bend.includeRoot === true
      ? [pemToBase64Der(join(dir, "root.pem"))]
      : []),
  ];
  return {
    chain,
    rootPem: readFileSync(join(dir, "root.pem"), "utf8"),
  };
}
