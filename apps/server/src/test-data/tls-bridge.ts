import "./only-in-tests";

import { generateKeyPair, sign } from "node:crypto";
import { Duplex } from "node:stream";
import { promisify } from "node:util";
import type { PipeStream } from "../host/http/mac-link";

const DER = {
  bitStr: 0x03,
  byteMax: 256,
  cnOidHex: "550403",
  ctxV: 0xa0,
  ecdsaSha256OidHex: ["2a", "86", "48", "ce", "3d", "04", "03", "02"].join(""),
  int: 0x02,
  lenOne: 0x81,
  lenTwo: 0x82,
  oid: 0x06,
  pemLine: /.{1,64}/gu,
  seq: 0x30,
  set: 0x31,
  shortMax: 128,
  utc: 0x17,
  utf8: 0x0c,
  x509v3: 2,
} as const;

const generateKeyPairAsync = promisify(generateKeyPair);

const der = (tag: number, content: Buffer): Buffer => {
  const len = content.length;
  if (len < DER.shortMax) {
    return Buffer.concat([Buffer.from([tag, len]), content]);
  }
  if (len < DER.byteMax) {
    return Buffer.concat([Buffer.from([tag, DER.lenOne, len]), content]);
  }
  const hi = Math.floor(len / DER.byteMax);
  const lo = len % DER.byteMax;
  return Buffer.concat([Buffer.from([tag, DER.lenTwo, hi, lo]), content]);
};

const seq = (...items: Buffer[]): Buffer => der(DER.seq, Buffer.concat(items));
const oid = (hex: string): Buffer => der(DER.oid, Buffer.from(hex, "hex"));
const int = (bytes: number[]): Buffer => der(DER.int, Buffer.from(bytes));
const utc = (value: string): Buffer =>
  der(DER.utc, Buffer.from(value, "ascii"));

/** A self-signed ECDSA certificate for `localhost`, built in memory with no subprocesses. */
const selfSignedCert = async (): Promise<{ cert: string; key: string }> => {
  const { privateKey, publicKey } = await generateKeyPairAsync("ec", {
    namedCurve: "prime256v1",
  });
  const alg = seq(oid(DER.ecdsaSha256OidHex));
  const name = seq(
    der(
      DER.set,
      seq(oid(DER.cnOidHex), der(DER.utf8, Buffer.from("localhost")))
    )
  );
  const tbs = seq(
    der(DER.ctxV, int([DER.x509v3])),
    int([1]),
    alg,
    name,
    seq(utc("250101000000Z"), utc("490101000000Z")),
    name,
    publicKey.export({ format: "der", type: "spki" })
  );
  const sig = sign("sha256", tbs, privateKey);
  const certDer = seq(
    tbs,
    alg,
    der(DER.bitStr, Buffer.concat([Buffer.from([0]), sig]))
  );
  const body = (certDer.toString("base64").match(DER.pemLine) ?? []).join("\n");
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
};

interface StreamQueue {
  chunks: Buffer[];
  isEnded: boolean;
  wake: (() => void) | undefined;
}

const popChunk = async (q: StreamQueue, limit: number): Promise<number[]> => {
  if (q.chunks.length === 0 && !q.isEnded) {
    await new Promise<void>((resolve: () => void): void => {
      q.wake = resolve;
    });
  }
  const next = q.chunks.shift();
  if (!next) {
    return [];
  }
  if (next.length > limit) {
    q.chunks.unshift(next.subarray(limit));
    return [...next.subarray(0, limit)];
  }
  return [...next];
};

const endQueue = (q: StreamQueue): void => {
  q.isEnded = true;
  const { wake } = q;
  q.wake = undefined;
  wake?.();
};

const makeTransport = (q: StreamQueue): Duplex =>
  new Duplex({
    final(cb: (error?: Error | null) => void): void {
      endQueue(q);
      cb();
    },
    read(): void {
      // Driven by `send.writeAll` pushing server bytes.
    },
    write(
      chunk: Buffer,
      _enc: BufferEncoding,
      cb: (error?: Error | null) => void
    ): void {
      q.chunks.push(Buffer.from(chunk));
      const { wake } = q;
      q.wake = undefined;
      wake?.();
      cb();
    },
  });

/** Bridges a Node `tls.connect` client onto a synthetic iroh bidirectional stream. */
const tlsOverStream = (): PipeStream & {
  ends: string[];
  transport: Duplex;
} => {
  const q: StreamQueue = { chunks: [], isEnded: false, wake: undefined };
  const ends: string[] = [];
  const transport = makeTransport(q);
  return {
    ends,
    recv: {
      read: (limit: number): Promise<number[]> => popChunk(q, limit),
      stop: (): Promise<void> => {
        endQueue(q);
        return Promise.resolve();
      },
    },
    send: {
      finish: (): Promise<void> => {
        ends.push("finish");
        transport.end();
        return Promise.resolve();
      },
      reset: (): Promise<void> => {
        ends.push("reset");
        transport.destroy();
        return Promise.resolve();
      },
      writeAll: (bytes: number[]): Promise<void> => {
        transport.push(Buffer.from(bytes));
        return Promise.resolve();
      },
    },
    transport,
  };
};

export { selfSignedCert, tlsOverStream };
