import { describe, expect, it, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Duplex, PassThrough, Readable, Writable } from "node:stream";

import type { RecvStream, SendStream } from "@number0/iroh";

import { SECRETS, writeSecret } from "../../core/secret";
import { PUBLIC_PORT, WEB_PORT } from "./connector-http";
import type { MacLinkConnection, PipeStream } from "./mac-link";
import {
  acmeAnswers,
  answerAcme,
  handleConnection,
  keepMacLinkBound,
  PAIR_ALPN,
  pipe,
  REBIND_FIRST_MS,
  REBIND_MAX_MS,
  WEB_RELAY_ID,
} from "./mac-link";
import { pair } from "./oauth";
import {
  isPairedPhone,
  readOAuthState,
  updateOAuthState,
  revokePairedApp,
} from "./oauth-store";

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

test("a stream carries a request whole to the port and its answer whole back, then finishes; a port that is not there resets it", async () => {
  const server = Bun.serve({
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
    await pipe(stream, server.port, undefined, undefined, false);
    const answer = Buffer.from(stream.answer);
    const split = answer.indexOf("\r\n\r\n");
    expect(answer.subarray(0, 15).toString()).toBe("HTTP/1.1 200 OK");
    expect(answer.subarray(split + 4).equals(Buffer.from(body))).toBe(true);
    expect(stream.ends).toEqual(["finish"]);
  } finally {
    server.stop(true);
  }
  const refused = streamOf(new Uint8Array());
  await pipe(refused, server.port, undefined, undefined, false);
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

  const notAnId = connectionOf({
    alpn: PAIR_ALPN,
    frames: [
      `${pair(undefined, undefined, "p".repeat(43))}\n${"p".repeat(43)}\n${id}\nnot-a-key`,
    ],
    id,
  });
  await handleConnection(notAnId.connection, spy().pipeTo);
  expect(Buffer.from(notAnId.answer).toString()).toBe("refused");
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

test("mac-link-unreadable-state-closes-zero: sign-in state that cannot be read closes with code 0 (no 401) and pipes nothing", async () => {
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
  expect(closed).toEqual([0n]);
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

interface KeepAlivePeerState {
  answer: Buffer;
  ends: string[];
  isHalfClosed: boolean;
  openAfter: number;
  port: number;
}

const makeRawEofStream = (
  payload: Buffer,
  onEofReturned: () => void
): PipeStream & { answer: Buffer[]; ends: string[] } => {
  let isSent = false;
  let isSentEof = false;
  const answer: Buffer[] = [];
  const ends: string[] = [];
  return {
    answer,
    ends,
    recv: {
      read: (): Promise<number[]> => {
        if (!isSent) {
          isSent = true;
          return Promise.resolve([...payload]);
        }
        if (!isSentEof) {
          isSentEof = true;
          queueMicrotask(onEofReturned);
        }
        return Promise.resolve([]);
      },
      stop: (): Promise<void> => Promise.resolve(),
    },
    send: {
      finish: (): Promise<void> => {
        ends.push("finish");
        return Promise.resolve();
      },
      reset: (): Promise<void> => {
        ends.push("reset");
        return Promise.resolve();
      },
      writeAll: (bytes: number[]): Promise<void> => {
        answer.push(Buffer.from(bytes));
        return Promise.resolve();
      },
    },
  };
};

interface PeerSocketHandle {
  isHalfClosed: () => boolean;
  onRawEof: () => void;
  socket: Duplex;
}

const trackSocketDestroy = (
  socket: Duplex,
  openTracker: { count: number }
): void => {
  let isClosedCounted = false;
  const origDestroy = socket.destroy.bind(socket);
  openTracker.count += 1;
  socket.destroy = (err?: Error): Duplex => {
    if (!isClosedCounted) {
      isClosedCounted = true;
      openTracker.count -= 1;
    }
    return origDestroy(err);
  };
};

const createKeepAlivePeerSocket = (
  responseBody: string,
  isWebMode: boolean,
  openTracker: { count: number }
): PeerSocketHandle => {
  let isHalfClosed = false;
  let isHalfClosedAtEof = false;
  const serverOut = new PassThrough();
  const serverIn = new Writable({
    final(cb: (err?: Error) => void): void {
      isHalfClosed = true;
      if (isWebMode) {
        serverOut.end();
      }
      cb();
    },
    write(
      _chunk: Buffer,
      _enc: BufferEncoding,
      cb: (err?: Error) => void
    ): void {
      if (isWebMode) {
        serverOut.write(`HTTP/1.1 200 OK\r\n\r\n${responseBody}`);
      }
      cb();
    },
  });
  const socket = Duplex.fromWeb({
    readable: Readable.toWeb(serverOut),
    writable: Writable.toWeb(serverIn),
  });
  trackSocketDestroy(socket, openTracker);
  queueMicrotask((): void => {
    socket.emit("connect");
  });
  return {
    isHalfClosed: (): boolean => isHalfClosedAtEof,
    onRawEof: (): void => {
      isHalfClosedAtEof = isHalfClosed;
      if (isWebMode && !isHalfClosed) {
        socket.destroy(
          new Error("expected WEB_PORT half-close on raw relay EOF")
        );
        return;
      }
      if (!isWebMode) {
        serverOut.write(`HTTP/1.1 200 OK\r\n\r\n${responseBody}`);
        serverOut.end();
      }
    },
    socket,
  };
};

const runKeepAlivePeer = async (
  targetPort: number,
  responseBody: string,
  isWebMode: boolean,
  openTracker: { count: number }
): Promise<KeepAlivePeerState> => {
  let dialedPort = 0;
  let peer: PeerSocketHandle | undefined;
  const stream = makeRawEofStream(
    Buffer.from("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n"),
    (): void => {
      queueMicrotask((): void => {
        peer?.onRawEof();
      });
    }
  );
  await pipe(stream, targetPort, (port: number): Duplex => {
    dialedPort = port;
    peer = createKeepAlivePeerSocket(responseBody, isWebMode, openTracker);
    return peer.socket;
  });
  return {
    answer: Buffer.concat(stream.answer),
    ends: stream.ends,
    isHalfClosed: peer?.isHalfClosed() ?? false,
    openAfter: openTracker.count,
    port: dialedPort,
  };
};

const repeatKeepAlivePeers = async (
  count: number,
  openTracker: { count: number }
): Promise<KeepAlivePeerState[]> => {
  if (count <= 0) {
    return [];
  }
  const run = await runKeepAlivePeer(WEB_PORT, "web-ok", true, openTracker);
  return [run, ...(await repeatKeepAlivePeers(count - 1, openTracker))];
};

// Regression case: mac-link-web-eof-leak
describe("mac-link-web-eof-leak", () => {
  const repeats = 5;

  it("web port half-closes keep-alive loopback sockets on raw relay EOF while phone port stays open until the server answers", async (): Promise<void> => {
    const openTracker = { count: 0 };
    const webResults = await repeatKeepAlivePeers(repeats, openTracker);
    const phoneResult = await runKeepAlivePeer(
      PUBLIC_PORT,
      "phone-ok",
      false,
      openTracker
    );
    expect(
      webResults.map((r) => ({
        body: r.answer.toString("utf8"),
        ends: r.ends,
        isHalfClosed: r.isHalfClosed,
        openAfter: r.openAfter,
        port: r.port,
      }))
    ).toStrictEqual(
      Array.from({ length: repeats }, () => ({
        body: "HTTP/1.1 200 OK\r\n\r\nweb-ok",
        ends: ["finish"],
        isHalfClosed: true,
        openAfter: 0,
        port: WEB_PORT,
      }))
    );
    expect({
      body: phoneResult.answer.toString("utf8"),
      ends: phoneResult.ends,
      isHalfClosed: phoneResult.isHalfClosed,
      openAfter: phoneResult.openAfter,
      port: phoneResult.port,
    }).toStrictEqual({
      body: "HTTP/1.1 200 OK\r\n\r\nphone-ok",
      ends: ["finish"],
      isHalfClosed: false,
      openAfter: 0,
      port: PUBLIC_PORT,
    });
  });
  it("explicit isWeb=false treats a port colliding with WEB_PORT as a phone stream", async (): Promise<void> => {
    const openTracker = { count: 0 };
    let peer: PeerSocketHandle | undefined;
    const stream = makeRawEofStream(
      Buffer.from("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n"),
      (): void => {
        queueMicrotask((): void => {
          peer?.onRawEof();
        });
      }
    );
    await pipe(
      stream,
      WEB_PORT,
      (): Duplex => {
        peer = createKeepAlivePeerSocket(
          "phone-on-web-port",
          false,
          openTracker
        );
        return peer.socket;
      },
      undefined,
      false
    );
    expect(Buffer.concat(stream.answer).toString("utf8")).toBe(
      "HTTP/1.1 200 OK\r\n\r\nphone-on-web-port"
    );
    expect(peer?.isHalfClosed()).toBe(false);
    expect(openTracker.count).toBe(0);
  });
});

describe("mac-link-rebind (#3250): a closed endpoint is bound again", () => {
  /** A made-up caller, as the endpoint hands it out. */
  interface Caller {
    id: number;
  }
  /** A made-up endpoint: hands out `callers` in turn, then closes (`null`) or throws `failure`. */
  const endpointOf = (callers: Caller[], failure?: Error) => {
    const closed: boolean[] = [];
    return {
      acceptNext: () => {
        const next = callers.shift();
        if (next) {
          return Promise.resolve(next);
        }
        return failure ? Promise.reject(failure) : Promise.resolve(null);
      },
      close: () => {
        closed.push(true);
        return Promise.resolve();
      },
      closed,
    };
  };
  const caller: Caller = { id: 1 };
  const waitsInto = (waits: number[]) => (ms: number) => {
    waits.push(ms);
    return Promise.resolve();
  };

  test("an endpoint whose acceptNext gives null is closed before the next bind, and the new one carries callers", async () => {
    const order: string[] = [];
    const first = endpointOf([]);
    const firstClose = first.close;
    first.close = () => {
      order.push("close");
      return firstClose();
    };
    const second = endpointOf([caller]);
    const endpoints = [first, second];
    let made = 0;
    const binds: Promise<unknown>[] = [];
    const carried: Caller[] = [];
    const waits: number[] = [];
    await keepMacLinkBound({
      bind: () => {
        made += 1;
        order.push("bind");
        return Promise.resolve(endpoints[made - 1] ?? second);
      },
      carry: (incoming: Caller) => {
        carried.push(incoming);
        return Promise.resolve();
      },
      isStopped: () => binds.length === 2 && waits.length === 2,
      onBind: (binding) => {
        binds.push(binding);
      },
      wait: waitsInto(waits),
    });
    expect(binds.length).toBe(2);
    expect(await binds[1]).toBe(second);
    expect(carried).toEqual([caller]);
    expect(first.closed).toEqual([true]);
    expect(order.slice(0, 3)).toEqual(["bind", "close", "bind"]);
    // The first endpoint carried no one, so the wait after it doubled; the second carried a caller and reset it.
    expect(waits).toEqual([REBIND_FIRST_MS, REBIND_FIRST_MS]);
  });

  test("an acceptNext that throws rebinds too; failing binds and endpoints that carry no one wait twice as long each time, up to the cap", async () => {
    const outcomes: (() => Promise<ReturnType<typeof endpointOf>>)[] = [
      () => Promise.resolve(endpointOf([], new Error("connection lost"))),
      ...Array.from(
        { length: 8 },
        () => () => Promise.reject(new Error("no network"))
      ),
      () => Promise.resolve(endpointOf([])),
    ];
    let binds = 0;
    const waits: number[] = [];
    await keepMacLinkBound({
      bind: () => {
        binds += 1;
        const next = outcomes[binds - 1];
        if (!next) {
          throw new Error(`unexpected bind #${binds}`);
        }
        return next();
      },
      carry: (_incoming: Caller) => Promise.resolve(),
      isStopped: () => binds === outcomes.length,
      onBind: () => {
        // Nothing reads the binding here.
      },
      wait: waitsInto(waits),
    });
    expect(waits).toEqual([
      REBIND_FIRST_MS,
      REBIND_FIRST_MS * 2,
      REBIND_FIRST_MS * 4,
      REBIND_FIRST_MS * 8,
      REBIND_FIRST_MS * 16,
      REBIND_FIRST_MS * 32,
      REBIND_MAX_MS,
      REBIND_MAX_MS,
      REBIND_MAX_MS,
      REBIND_MAX_MS,
    ]);
  });
});

test("each piped stream says whether its phone reaches the Mac directly now, and takes an unread path for the relay", async () => {
  const id = phoneId("path-app");
  const code = pair(undefined, undefined, "q".repeat(43));
  await handleConnection(
    connectionOf({
      alpn: PAIR_ALPN,
      frames: [`${code}\n${"q".repeat(43)}\n`, ""],
      id,
    }).connection,
    spy().pipeTo
  );
  let paths: {
    remoteAddr?: string;
    isIp: boolean;
    isRelay: boolean;
    isSelected: boolean;
  }[] = [];
  const relay = { isIp: false, isRelay: true, isSelected: true };
  const ip = { isIp: true, isRelay: false, isSelected: true };
  const unknown = { isIp: false, isRelay: false, isSelected: true };
  const asked: (() => boolean)[] = [];
  const local: (() => boolean)[] = [];
  const pipeTo: typeof pipe = (
    _stream,
    _port,
    _connect,
    isDirect,
    _web,
    isHere
  ) => {
    if (isHere) local.push(isHere);
    if (isDirect) {
      asked.push(isDirect);
    }
    return Promise.resolve();
  };
  const { connection } = connectionOf({ id });
  await handleConnection(
    Object.assign(connection, { paths: () => paths }),
    pipeTo
  ).catch(() => undefined);
  const now = () => asked[0]?.();
  for (const [now_, isDirect] of [
    [[], false],
    [[relay, { ...ip, isSelected: false }], false],
    [[{ ...relay, isSelected: false }, ip], true],
    [[ip, relay], false],
    [[ip, ip], false],
    [[unknown], false],
  ] as const) {
    paths = [...now_];
    expect(now()).toBe(isDirect);
    expect(local[0]?.()).toBe(false);
  }
  paths = [{ ...ip, remoteAddr: "127.0.0.1:3214" }];
  expect(local[0]?.()).toBe(true);
  paths = [{ ...ip, remoteAddr: "192.0.2.1:3214" }];
  expect(local[0]?.()).toBe(false);
  paths = [{ ...relay, remoteAddr: "127.0.0.1:3214" }];
  expect(local[0]?.()).toBe(false);
});

test("Mac proofs use their own wire field and revoke closes an open stream before another can pass", async () => {
  const id = phoneId("mac-app");
  const proof = "m".repeat(43);
  const code = pair(undefined, undefined, undefined, undefined, proof);
  for (const prefix of ["", "macApp:"]) {
    const attempt = connectionOf({
      alpn: PAIR_ALPN,
      frames: [`${code}\n${prefix}${proof}`],
      id,
    });
    await handleConnection(attempt.connection, spy().pipeTo);
    expect(Buffer.from(attempt.answer).toString()).toBe(
      prefix === "" ? "refused" : "ok"
    );
  }
  const client = "paired-desktop";
  updateOAuthState((s) => ({
    ...s,
    clients: {
      ...s.clients,
      [client]: {
        name: "Desktop",
        redirects: [],
        macApp: true,
        macAppIds: [id],
      },
    },
    pairing: undefined,
  }));
  const { connection, closed } = connectionOf({ id });
  const { piped, pipeTo } = spy();
  const active = handleConnection(connection, pipeTo);
  await Promise.resolve();
  revokePairedApp(client, "remove desktop", "tap");
  expect(closed).toEqual([401n]);
  await active;
  expect(piped).toHaveLength(1);
  const after = connectionOf({ id });
  await handleConnection(after.connection, pipeTo);
  expect(after.closed).toEqual([401n]);
});

// Write the synthetic file directly, as another process would, bypassing the gateway's change notifications.
async function externalCut(mode: "idle" | "stream" | "expiry") {
  const saved = readOAuthState();
  const id = phoneId(mode);
  const { connection, closed } = connectionOf({ id });
  const { piped, pipeTo } = spy();
  const resume = Promise.withResolvers<void>();
  const idle = Promise.withResolvers<void>();
  const accept = connection.acceptBi.bind(connection);
  const close = connection.close.bind(connection);
  connection.acceptBi = async () => {
    if (piped.length > 0) {
      idle.resolve();
      await resume.promise;
    }
    return await accept();
  };
  connection.close = (code, reason) => {
    close(code, reason);
    resume.resolve();
  };
  const initial = { clients: {}, refresh: {} };
  const proof = {
    hash: "test",
    phoneIds: [id],
    prover: id,
    expires: Date.now() + 60_000,
    tries: 0,
  };
  const paired = {
    ...initial,
    phoneIds: [id],
    clients: { phone: { name: "Phone", redirects: [], phoneIds: [id] } },
  };
  const write = (state: unknown) => writeSecret("oauth", JSON.stringify(state));
  write(mode === "expiry" ? { ...initial, pairing: proof } : paired);
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    resume.resolve();
  }, 3000);
  try {
    const active = handleConnection(connection, pipeTo);
    await Promise.race([idle.promise, active]);
    expect(piped).toHaveLength(1);
    write(
      mode === "expiry"
        ? { ...initial, pairing: { ...proof, expires: Date.now() - 1 } }
        : initial
    );
    if (mode === "stream") resume.resolve();
    await active;
    expect(timedOut).toBe(false);
    expect(piped).toHaveLength(1);
    return closed;
  } finally {
    clearTimeout(timeout);
    resume.resolve();
    write(saved);
  }
}
test("a revoke from another process closes an idle connection", async () => {
  expect(await externalCut("idle")).toEqual([401n]);
});
test("a revoke on disk refuses the next stream before the timer runs", async () => {
  expect(await externalCut("stream")).toEqual([401n]);
});
test("an unfinished proof expiring on disk closes its idle connection", async () => {
  expect(await externalCut("expiry")).toEqual([401n]);
});

test("keep-phone-pairing guard: empty list closes link 401 then real list returns and link admits again", async () => {
  const saved = readOAuthState();
  const id = phoneId("guard-link-recover");
  const paired = {
    clients: { phone: { name: "Phone", redirects: [], phoneIds: [id] } },
    phoneIds: [id],
    refresh: {},
  };
  try {
    writeSecret("oauth", JSON.stringify({ clients: {}, refresh: {} }));
    const refused = connectionOf({ id });
    await handleConnection(refused.connection, spy().pipeTo);
    expect(refused.closed).toEqual([401n]);

    writeSecret("oauth", JSON.stringify(paired));
    const ok = connectionOf({ id });
    const { piped, pipeTo } = spy();
    await handleConnection(ok.connection, pipeTo).catch(() => undefined);
    expect(ok.closed).toEqual([]);
    expect(piped).toHaveLength(2);
  } finally {
    writeSecret("oauth", JSON.stringify(saved));
  }
});

test("keep-phone-pairing guard: real removal closes link 401 and stays refused after 20 retries", async () => {
  const saved = readOAuthState();
  const id = phoneId("guard-link-revoked");
  const client = "guard-link-client";
  try {
    writeSecret(
      "oauth",
      JSON.stringify({
        clients: { [client]: { name: "Phone", redirects: [], phoneIds: [id] } },
        phoneIds: [id],
        refresh: {},
      })
    );
    revokePairedApp(client, "remove guard link phone", "tap");
    for (let i = 0; i < 20; i += 1) {
      const attempt = connectionOf({ id });
      await handleConnection(attempt.connection, spy().pipeTo);
      expect(attempt.closed).toEqual([401n]);
    }
  } finally {
    writeSecret("oauth", JSON.stringify(saved));
  }
});
