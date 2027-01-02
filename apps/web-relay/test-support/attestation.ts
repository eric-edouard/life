import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A made-up App Attest attestation, chained to a made-up root by `openssl`, shaped as Apple's: the relay's checks run on
// it whole. Each test bends one part to see that check refuse.

const sha256 = (...parts: Uint8Array[]) => {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return hash.digest();
};

function openssl(dir: string, ...args: string[]) {
  const run = Bun.spawnSync(["openssl", ...args], { cwd: dir, stderr: "pipe" });
  if (run.exitCode !== 0) {
    throw new Error(`openssl ${args[0]}: ${run.stderr.toString()}`);
  }
}

/** CBOR for the attestation's few types: maps with text keys, arrays, byte and text strings, small integers. */
export function cbor(value: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) {
      return Buffer.from([major * 32 + n]);
    }
    const size = n < 256 ? 1 : 4;
    const bytes = Buffer.alloc(size);
    bytes.writeUIntBE(n, 0, size);
    return Buffer.concat([
      Buffer.from([major * 32 + (size === 1 ? 24 : 26)]),
      bytes,
    ]);
  };
  if (typeof value === "number") {
    return head(0, value);
  }
  if (typeof value === "string") {
    return Buffer.concat([
      head(3, Buffer.byteLength(value)),
      Buffer.from(value),
    ]);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([head(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  }
  if (typeof value !== "object" || value === null) {
    throw new Error("CBOR expects an object");
  }
  const entries = Object.entries(value);
  return Buffer.concat([
    head(5, entries.length),
    ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)]),
  ]);
}

const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
let caDir: string | undefined;
/** The made-up root and intermediate, made once per process: each attestation only issues its own leaf. */
function madeUpCa() {
  if (caDir !== undefined && caDir !== "") {
    return caDir;
  }
  const dir = mkdtempSync(join(tmpdir(), "attest-"));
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
    "/CN=Made-up Root",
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
    "/CN=Made-up Intermediate"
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
  caDir = dir;
  return dir;
}

export interface MadeAttestation {
  attestation: Buffer;
  keyId: Buffer;
  rootPem: string;
}

/** An attestation for `appId` and `clientDataHash`, with any part bent by `bend`. */
export function makeAttestation(
  appId: string,
  clientDataHash: Uint8Array,
  bend: {
    aaguid?: string;
    nonce?: Buffer;
    rpId?: string;
    counter?: number;
  } = {}
): MadeAttestation {
  const dir = madeUpCa();
  openssl(
    dir,
    "req",
    "-new",
    ...ec,
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    "-subj",
    "/CN=made-up-key"
  );

  const jwk = createPublicKey(readFileSync(join(dir, "leaf.key"))).export({
    format: "jwk",
  });
  const keyId = sha256(
    Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x ?? "", "base64url"),
      Buffer.from(jwk.y ?? "", "base64url"),
    ])
  );
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(bend.counter ?? 0);
  const idLength = Buffer.alloc(2);
  idLength.writeUInt16BE(32);
  const authData = Buffer.concat([
    sha256(Buffer.from(bend.rpId ?? appId)),
    Buffer.from([0x40]),
    counter,
    Buffer.from(bend.aaguid ?? "appattestdevelop"),
    idLength,
    keyId,
  ]);
  const nonce = bend.nonce ?? sha256(authData, clientDataHash);
  writeFileSync(
    join(dir, "leaf.ext"),
    `1.2.840.113635.100.8.2=DER:3024a1220420${nonce.toString("hex")}\n`
  );
  openssl(
    dir,
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "int.pem",
    "-CAkey",
    "int.key",
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "365",
    "-extfile",
    "leaf.ext"
  );

  const der = (file: string) => {
    openssl(dir, "x509", "-in", file, "-outform", "DER", "-out", `${file}.der`);
    return readFileSync(join(dir, `${file}.der`));
  };
  return {
    attestation: cbor({
      attStmt: {
        receipt: Buffer.from("receipt"),
        x5c: [der("leaf.pem"), der("int.pem")],
      },
      authData,
      fmt: "apple-appattest",
    }),
    keyId,
    rootPem: readFileSync(join(dir, "root.pem"), "utf8"),
  };
}
