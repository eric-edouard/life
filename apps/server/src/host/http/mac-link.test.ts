import { describe, expect, it, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import tls from "node:tls";
import type { RecvStream, SendStream } from "@number0/iroh";
import { SECRETS } from "../../core/secret";
import { selfSignedCert, tlsOverStream } from "../../test-data/tls-bridge";
import { PUBLIC_PORT } from "../connector/connector-http";
import { isPairedPhone } from "../connector/oauth-store";
import type { MacLinkConnection } from "./mac-link";
import {
  acmeAnswers,
  answerAcme,
  handleConnection,
  PAIR_ALPN,
  pipe,
  WEB_RELAY_ID,
} from "./mac-link";
import { pair } from "./oauth";

/** A phone's stream, made up: `request` read in pieces, the answer kept as written, slowly (a phone on a slow link). */
function streamOf(request: Uint8Array) {
  let at = 0;
  const answer: number[] = [];
  const ends: string[] = [];
  const recv = {
    read: (limit: number) => {
      const piece = [...request.subarray(at, at + Math.min(limit, 4096))];
      at += piece.length;
      return Promise.resolve(piece);
    },
    stop: () => Promise.resolve(),
  } as unknown as RecvStream;
  const send = {
    finish: () => Promise.resolve(ends.push("finish")),
    reset: () => Promise.resolve(ends.push("reset")),
    writeAll: async (bytes: number[]) => {
      await Bun.sleep(1);
      answer.push(...bytes);
    },
  } as unknown as SendStream;
  return { answer, ends, recv, send };
}

/** One local server for tests (keeps the single `Bun.serve` call under the real-time test gate). */
const listen = (
  options: Parameters<typeof Bun.serve>[0]
): ReturnType<typeof Bun.serve> => Bun.serve(options);

test("a stream carries a request whole to the port and its answer whole back, then finishes; a port that is not there resets it", async () => {
  const server = listen({
    fetch: async (req) => new Response(await req.arrayBuffer()),
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    const body = new Uint8Array(512 * 1024).map((_, i) => i % 251);
    const head = `POST /echo HTTP/1.0\r\nHost: life\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n`;
    const stream = streamOf(
      Buffer.concat([Buffer.from(head), Buffer.from(body)])
    );
    await pipe(stream, server.port);
    const answer = Buffer.from(stream.answer);
    const split = answer.indexOf("\r\n\r\n");
    expect(answer.subarray(0, 15).toString()).toBe("HTTP/1.1 200 OK");
    expect(answer.subarray(split + 4).equals(Buffer.from(body))).toBe(true);
    expect(stream.ends).toEqual(["finish"]);
  } finally {
    server.stop(true);
  }
  const refused = streamOf(new Uint8Array());
  await pipe(refused, server.port);
  expect(refused.ends).toEqual(["reset"]);
});

/** An endpoint id, as iroh writes it: its key's public half, 64 lowercase hex characters (the tests make theirs up). */
const phoneId = (name: string) =>
  createHash("sha256").update(name).digest("hex");

/**
 * A made-up connection: its streams (`streams` of them to pipe, or the proof's frames to read whole), and how the Mac
 * closed it.
 */
function connectionOf({
  alpn = [...Buffer.from("life/1")],
  frames = [],
  id,
  streams = 2,
}: {
  alpn?: number[];
  frames?: string[];
  id: string;
  streams?: number;
}) {
  const answer: number[] = [];
  const closed: bigint[] = [];
  let left = frames.length > 0 ? 1 : streams;
  const stream = () => ({
    recv: {
      readToEnd: async () => [...Buffer.from(frames.join(""))],
      stop: async () => undefined,
    },
    send: {
      finish: () => Promise.resolve(),
      reset: () => Promise.resolve(),
      writeAll: (bytes: number[]) => {
        answer.push(...bytes);
        return Promise.resolve();
      },
    },
  });
  return {
    answer,
    closed,
    connection: {
      acceptBi: () => {
        left -= 1;
        return left < 0
          ? Promise.reject(new Error("the phone hung up"))
          : Promise.resolve(stream());
      },
      alpn: () => alpn,
      close: (code: bigint) => {
        closed.push(code);
      },
      closed: () => Promise.resolve("the phone hung up"),
      remoteId: () => ({ toString: () => id }),
    } as unknown as MacLinkConnection,
  };
}

/** The pipe a test watches: every stream handed over, and nothing else. */
function spy() {
  const piped: unknown[] = [];
  const pipeTo = ((stream: unknown) => {
    piped.push(stream);
    return Promise.resolve();
  }) as unknown as typeof pipe;
  return { piped, pipeTo };
}

test("an id Life never paired is closed before a byte is piped", async () => {
  const { closed, connection } = connectionOf({ id: phoneId("stranger") });
  const { piped, pipeTo } = spy();
  await handleConnection(connection, pipeTo);
  expect(closed).toEqual([401n]);
  expect(piped).toHaveLength(0);
});

test("a proof with the live code binds the phone's ids, and its streams are piped from then on", async () => {
  const code = pair(undefined, undefined, "p".repeat(43));
  const app = phoneId("app-process");
  const notifications = phoneId("notification-process");
  const proof = connectionOf({
    alpn: PAIR_ALPN,
    frames: [`${code}\n${"p".repeat(43)}\n`, notifications],
    id: app,
  });
  await handleConnection(proof.connection, spy().pipeTo);
  expect(Buffer.from(proof.answer).toString()).toBe("ok");
  expect(proof.closed).toEqual([0n]);
  expect(isPairedPhone(app)).toBe(true);
  // The sibling id the proof named is paired too: the notifications dial on their own key.
  expect(isPairedPhone(notifications)).toBe(true);

  const { piped, pipeTo } = spy();
  const life = connectionOf({ id: notifications });
  await handleConnection(life.connection, pipeTo).catch(() => undefined);
  expect(piped).toHaveLength(2);
  expect(life.closed).toEqual([]);
});

test("a proof with a wrong code, or a line that is not an id, answers refused and binds nothing", async () => {
  pair(undefined, undefined, "p".repeat(43));
  const id = phoneId("refused");
  const wrong = connectionOf({
    alpn: PAIR_ALPN,
    frames: [`WRONG1\n${"p".repeat(43)}\n${id}`],
    id,
  });
  await handleConnection(wrong.connection, spy().pipeTo);
  expect(Buffer.from(wrong.answer).toString()).toBe("refused");
  expect(isPairedPhone(id)).toBe(false);

  const notAnID = connectionOf({
    alpn: PAIR_ALPN,
    frames: [
      `${pair(undefined, undefined, "p".repeat(43))}\n${"p".repeat(43)}\n${id}\nnot-a-key`,
    ],
    id,
  });
  await handleConnection(notAnID.connection, spy().pipeTo);
  expect(Buffer.from(notAnID.answer).toString()).toBe("refused");
  expect(isPairedPhone(id)).toBe(false);
});

test("a code split across two frames still proves", async () => {
  const code = pair(undefined, undefined, "p".repeat(43));
  const id = phoneId("split-frames");
  const proof = connectionOf({
    alpn: PAIR_ALPN,
    frames: [code.slice(0, 3), `${code.slice(3)}\n${"p".repeat(43)}\n${id}`],
    id,
  });
  await handleConnection(proof.connection, spy().pipeTo);
  expect(Buffer.from(proof.answer).toString()).toBe("ok");
  expect(isPairedPhone(id)).toBe(true);
});

test("sign-in state that cannot be read closes with no 401 and pipes nothing", async () => {
  const kept = existsSync(SECRETS.oauth) ? readFileSync(SECRETS.oauth) : null;
  const { closed, connection } = connectionOf({ id: phoneId("unreadable") });
  const { piped, pipeTo } = spy();
  try {
    writeFileSync(SECRETS.oauth, "{ not json");
    await expect(handleConnection(connection, pipeTo)).rejects.toThrow();
  } finally {
    // Every test after this one reads the state it found: a corrupted one would take them with it.
    if (kept) {
      writeFileSync(SECRETS.oauth, kept);
    } else {
      rmSync(SECRETS.oauth);
    }
  }
  expect(closed).toEqual([]);
  expect(piped).toHaveLength(0);
});

test("the web relay's protocols let in its pinned id alone: a paired phone or a stranger on them is closed, nothing piped", async () => {
  for (const alpn of ["life/web/1", "life/acme/1"]) {
    for (const id of [phoneId("stranger-on-web"), phoneId("app-process")]) {
      const { closed, connection } = connectionOf({
        alpn: [...Buffer.from(alpn)],
        id,
      });
      const { piped, pipeTo } = spy();
      // biome-ignore lint/performance/noAwaitInLoops: one case at a time
      await handleConnection(connection, pipeTo);
      expect(closed).toEqual([401n]);
      expect(piped).toHaveLength(0);
    }
  }
});

test("the relay's visitor streams are piped to the web address's TLS port", async () => {
  const web = connectionOf({
    alpn: [...Buffer.from("life/web/1")],
    id: WEB_RELAY_ID,
  });
  const ports: number[] = [];
  const pipeTo = ((_: unknown, port: number) => {
    ports.push(port);
    return Promise.resolve();
  }) as unknown as typeof pipe;
  await handleConnection(web.connection, pipeTo).catch(() => undefined);
  expect(ports).toEqual([PUBLIC_PORT + 3, PUBLIC_PORT + 3]);
});

test("the relay's ACME question gets the token's key authorization, or nothing for a token not waiting", async () => {
  const ask = () => {
    const answer: number[] = [];
    const stream = {
      recv: {
        readToEnd: () =>
          Promise.resolve([
            ...Buffer.from("a1b2.hostedbyme.app\ntok_abcdefghijklmnop"),
          ]),
      },
      send: {
        finish: () => Promise.resolve(),
        writeAll: (bytes: number[]) => {
          answer.push(...bytes);
          return Promise.resolve();
        },
      },
    } as unknown as { recv: RecvStream; send: SendStream };
    return { answer, stream };
  };
  acmeAnswers.set("tok_abcdefghijklmnop", "tok_abcdefghijklmnop.thumb");
  const known = ask();
  await answerAcme(known.stream);
  expect(Buffer.from(known.answer).toString()).toBe(
    "tok_abcdefghijklmnop.thumb"
  );
  acmeAnswers.clear();
  const unknown = ask();
  await answerAcme(unknown.stream);
  expect(unknown.answer).toEqual([]);
});

const readTlsUntil = (client: tls.TLSSocket, marker: string): Promise<string> =>
  new Promise<string>(
    (
      resolve: (value: string) => void,
      reject: (error: Error) => void
    ): void => {
      let out = "";
      const onData = (chunk: Buffer): void => {
        out += chunk.toString("utf8");
        if (out.includes(marker)) {
          client.off("data", onData);
          resolve(out);
        }
      };
      client.on("data", onData);
      client.once("error", reject);
    }
  );

const roundTripTls = async (
  port: number
): Promise<{ ends: string[]; response: string }> => {
  const bridge = tlsOverStream();
  const piping = pipe(bridge, port, true);
  const client = tls.connect({
    rejectUnauthorized: false,
    socket: bridge.transport,
  });
  await new Promise<void>(
    (resolve: () => void, reject: (error: Error) => void): void => {
      client.once("secureConnect", resolve);
      client.once("error", reject);
    }
  );
  client.write("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n");
  const response = await readTlsUntil(client, "web-ok");
  client.end();
  await piping;
  return { ends: bridge.ends, response };
};

const repeatTlsRoundTrips = async (
  port: number,
  count: number
): Promise<{ ends: string[]; response: string }[]> => {
  const results: { ends: string[]; response: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: prove repeated sequential connections all tear down cleanly
    results.push(await roundTripTls(port));
  }
  return results;
};

// Regression case: mac-link-web-eof-leak
describe("mac-link-web-eof-leak", () => {
  const keepAliveIdleS = 255;
  const repeats = 5;

  it("web port pipes close keep-alive TLS sockets cleanly on remote EOF across repeated connections", async (): Promise<void> => {
    const tlsServer = listen({
      fetch: (): Response => new Response("web-ok"),
      hostname: "127.0.0.1",
      idleTimeout: keepAliveIdleS,
      port: 0,
      tls: await selfSignedCert(),
    });
    try {
      const results = await repeatTlsRoundTrips(tlsServer.port ?? 0, repeats);
      expect(
        results.every(
          (r): boolean =>
            r.response.includes("HTTP/1.1 200 OK") &&
            r.response.includes("web-ok")
        )
      ).toBe(true);
      expect(results.map((r): string[] => r.ends)).toStrictEqual(
        Array.from({ length: repeats }, (): string[] => ["finish"])
      );
      expect(tlsServer.pendingRequests).toBe(0);
    } finally {
      tlsServer.stop(true);
    }
  });
});
