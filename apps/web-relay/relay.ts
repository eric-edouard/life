import type { Socket } from "node:net";
import { createServer } from "node:net";

import type { Endpoint } from "@number0/iroh";

import { ADMIN_PORT, adminHandler, newNameAlertOf } from "./admin";
import { porkbunDns } from "./dns";
import { DOMAIN, nameOfHost } from "./names";
import { signupDesk } from "./signup";
import type { Slot } from "./slots";
import { slotsOf } from "./slots";
import {
  helloLengthOf,
  MAX_HELLO,
  MAX_PROXY_LINE,
  proxySourceOf,
  sniOf,
} from "./sni";
import type { Store } from "./store";
import { openStore } from "./store";

export interface RelayRecvStream {
  read: (sizeLimit: number) => Promise<number[]>;
  readToEnd: (sizeLimit: number) => Promise<number[]>;
  stop: (errorCode: bigint) => Promise<void>;
}
export interface RelaySendStream {
  finish: () => Promise<void>;
  reset: (errorCode: bigint) => Promise<void>;
  writeAll: (buf: number[]) => Promise<void>;
}
export interface RelayBiStream {
  recv: RelayRecvStream;
  send: RelaySendStream;
}
export interface DialConnection {
  close: (errorCode: bigint, reason: number[]) => void;
  closed: () => Promise<unknown>;
  openBi: () => Promise<RelayBiStream>;
}
export interface DialEndpoint<Addr = unknown> {
  connect: (addr: Addr, alpn: number[]) => Promise<DialConnection>;
}
export interface DialIroh<Id = unknown, Addr = unknown> {
  EndpointAddr: new (id: Id, relayUrl?: string | null) => Addr;
  EndpointId: { fromString: (id: string) => Id };
}
export interface SignupStream {
  recv: Pick<RelayRecvStream, "readToEnd">;
  send: Partial<RelaySendStream>;
}
export interface SignupConnection {
  acceptBi: () => Promise<SignupStream>;
  close: (errorCode: bigint, reason: number[]) => void;
  closed: () => Promise<unknown>;
  remoteId: () => { toString: () => string };
}
export interface SignupIncoming {
  accept: () => Promise<{ connect: () => Promise<SignupConnection> }>;
  refuse: () => Promise<void>;
}
export interface SignupEndpoint {
  acceptNext: () => Promise<SignupIncoming | null>;
}

/** Runs a best-effort stream/connection teardown whose rejection means the peer already closed. */
const settleTeardown = async (work: Promise<unknown>): Promise<void> => {
  try {
    await work;
  } catch {
    // Peer or stream already closed during teardown.
  }
};

const retainedEndpoints: Endpoint[] = [];

// The web relay, `relay.hostedbyme.app` on Fly: it gives each Life install a web address, `<name>.hostedbyme.app`, and
// reaches that install's Mac over iroh by the Mac link's key. Privacy: on 443 it reads only the name a visitor's TLS
// asks for (SNI) and passes every byte on unopened, so TLS ends on the Mac, which alone holds its certificate's key; on
// 80 it passes only Let's Encrypt's HTTP-01 challenges, the rest redirected. It sees visitors' and Macs' IP addresses,
// names, when and how much; it stores names, Mac ids, ACME account URLs and dates, never an IP address or content.

/** The protocols a Mac answers the relay on (Bundle B pins the relay's id for these alone), and the one Macs ask on. */
export const WEB_ALPN = [...Buffer.from("life/web/1")];
export const ACME_ALPN = [...Buffer.from("life/acme/1")];
export const SIGNUP_ALPN = [...Buffer.from("life/signup/1")];
/** The Mac link's home relay (`host/http/mac-link.ts`): where a Mac is dialed. */
const IROH_RELAY = "https://aps1-1.relay.n0.iroh.link./";
const REQUEST_BYTES = 16 * 1024;
const CHUNK = 64 * 1024;
const HELLO_WAIT_MS = 10_000;
/** A visitor's connection with nothing moving either way this long is closed (a connector's stream pings well within). */
const IDLE_MS = 60 * 60_000;
/**
 * Visitors' connections on 443 at once (`fly.toml`'s hard limit sits above, so the relay sees the next one and makes
 * room). Before its hello is routed a connection counts against its source; once routed, against its source and name,
 * so many installs behind one address (a carrier's, a connector provider's) never crowd each other out.
 */
export const MAX_TLS = 2000;
const HELLO_PER_SOURCE = 64;
const ROUTED_PER_SOURCE_NAME = 256;
/** Macs connected for sign-up at once, and connections one Mac key may hold: past the first the idlest goes. */
const MAX_MACS = 500;
const PER_MAC = 4;
/** A sign-up connection's whole life: a Mac asks once and closes (`web-address.ts` `askRelay`). */
const SIGNUP_LIFETIME_MS = 30_000;
const STREAMS_PER_CONNECTION = 4;
/** Open connections to Macs (two ALPNs each), above the names years of sign-ups give (10 a week). */
const MAX_DIALED = 4096;
/** Let's Encrypt's challenge asks on 80 at once: per host (its vantage points ask together), and in all. */
const ACME_PER_HOST = 8;
const ACME_IN_FLIGHT = 64;
const ACME_WAIT_MS = 5000;
const ACME_TOKEN = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]{16,128})$/;

const envOf = (key: string): string | undefined => process.env[key];
const need = (key: string) => {
  const value = envOf(key) ?? "";
  if (value === "") {
    throw new Error(`${key} is not set`);
  }
  return value;
};

/** The relay's iroh endpoint and the open connection to each Mac it reached. */
export function macDialer<Id, Addr>(
  endpoint: DialEndpoint<Addr>,
  { EndpointAddr, EndpointId }: DialIroh<Id, Addr>,
  maxDialed = MAX_DIALED
) {
  const open = new Map<string, Promise<DialConnection>>();
  const connectionTo = (macId: string, alpn: number[]) => {
    const key = `${macId} ${Buffer.from(alpn).toString("utf8")}`;
    let connection = open.get(key);
    if (!connection) {
      // Keys come from the store alone (one per name and ALPN), so this is a ceiling, never a queue.
      if (open.size >= maxDialed) {
        throw new Error("too many Macs dialed");
      }
      connection = endpoint.connect(
        new EndpointAddr(EndpointId.fromString(macId), IROH_RELAY),
        alpn
      );
      open.set(key, connection);
      const dialed = connection;
      // A retry may have replaced this entry; only forget it if it is still ours.
      const watchDialed = async () => {
        try {
          const c = await dialed;
          await c.closed();
        } catch {
          // Dial or connection ended; entry is removed below.
        } finally {
          if (open.get(key) === dialed) {
            open.delete(key);
          }
        }
      };
      void watchDialed();
    }
    return connection;
  };
  return {
    /** Closes every connection to the Mac, so each visitor's tunnel to it ends now (the kill switch). */
    close(macId: string): void {
      const keys = [...open.keys()].filter((key) =>
        key.startsWith(`${macId} `)
      );
      for (const key of keys) {
        // A connection that never opened has nothing to close.
        const pending = open.get(key);
        open.delete(key);
        if (pending !== undefined) {
          void settleTeardown(
            pending.then((c) => {
              c.close(0n, [...Buffer.from("retired")]);
            })
          );
        }
      }
    },
    /** A new stream to the Mac on `alpn`, over its open connection or a fresh one if that one failed. */
    async stream(macId: string, alpn: number[]): Promise<RelayBiStream> {
      const first = connectionTo(macId, alpn);
      try {
        return await (await first).openBi();
      } catch {
        // Another visitor may have retried already: forget only the connection that failed here.
        const key = `${macId} ${Buffer.from(alpn).toString("utf8")}`;
        if (open.get(key) === first) {
          open.delete(key);
        }
        return await (await connectionTo(macId, alpn)).openBi();
      }
    },
  };
}

type Dialer = ReturnType<typeof macDialer>;

export interface Timings {
  acmeWaitMs?: number;
  helloMs?: number;
  idleMs?: number;
  lifetimeMs?: number;
}

/**
 * One visitor on 443: Fly's PROXY line (its address), the ClientHello read whole, routed by its name, then both ways
 * piped unopened. A connection that sends neither in time is closed quietly (Fly's TCP check is one).
 */
export function serveTls(
  store: Store,
  dialer: Pick<Dialer, "stream">,
  { helloMs = HELLO_WAIT_MS, idleMs = IDLE_MS }: Timings = {},
  slots = visitorSlotsOf()
) {
  return createServer((socket) => {
    const opening: Opening = { bytes: Buffer.alloc(0) };
    const destroy = () => {
      socket.destroy();
    };
    const timer = setTimeout(destroy, helloMs);
    socket.setTimeout(idleMs, destroy);
    socket.on("close", () => {
      clearTimeout(timer);
      opening.slot?.release();
    });
    const handleHello = async (hello: Buffer) => {
      const host = sniOf(hello);
      const macId =
        host !== null && host !== ""
          ? store.macOfHost(nameOfHost(host), host)
          : null;
      const { slot } = opening;
      if (
        macId === null ||
        macId === "" ||
        slot?.rekey(`routed ${opening.source} ${host}`) !== true
      ) {
        socket.destroy();
        return;
      }
      try {
        await pipe(socket, hello, await dialer.stream(macId, WEB_ALPN), () => {
          slot.touch();
        });
      } catch {
        socket.destroy();
      }
    };
    const onData = (chunk: Buffer) => {
      const hello = openingStepOf(opening, chunk, (source) =>
        slots.take(`hello ${source}`, destroy)
      );
      if (hello === "wait") {
        return;
      }
      if (hello === "refuse") {
        socket.destroy();
        return;
      }
      socket.off("data", onData);
      socket.pause();
      clearTimeout(timer);
      void handleHello(hello);
    };
    socket.on("data", onData);
    socket.on("error", destroy);
  });
}

/**
 * Visitors' slots on 443: keys are `hello <address>` before routing and `routed <address> <host>` after, grouped by
 * address, so at the total an address only ever closes its own idlest connection, never another's.
 */
export const visitorSlotsOf = (
  perAddress = HELLO_PER_SOURCE,
  perAddressAndName = ROUTED_PER_SOURCE_NAME,
  total = MAX_TLS
) =>
  slotsOf(
    (key) => (key.startsWith("routed ") ? perAddressAndName : perAddress),
    total,
    Date.now,
    (key) => key.split(" ")[1] ?? key
  );

/** What a visitor has sent before it is routed: Fly's PROXY line, then the ClientHello. */
interface Opening {
  bytes: Buffer;
  slot?: Slot;
  source?: string;
}

/**
 * One more chunk of a visitor's opening: "wait" for more, "refuse", or the ClientHello whole. Its bytes are bounded
 * before they grow (a PROXY line and one record at most), and a header claiming more than one record is refused at once.
 */
function openingStepOf(
  opening: Opening,
  chunk: Buffer,
  takeSlot: (source: string) => Slot | null
): Buffer | "wait" | "refuse" {
  if (opening.bytes.length + chunk.length > MAX_PROXY_LINE + MAX_HELLO) {
    return "refuse";
  }
  opening.bytes = Buffer.concat([opening.bytes, chunk]);
  if (opening.source === undefined) {
    const proxy = proxySourceOf(opening.bytes);
    if (proxy === "short") {
      return "wait";
    }
    const slot = proxy ? takeSlot(proxy.source) : null;
    if (!(proxy && slot)) {
      return "refuse";
    }
    opening.slot = slot;
    opening.source = proxy.source;
    opening.bytes = opening.bytes.subarray(proxy.length);
  }
  const length = helloLengthOf(opening.bytes);
  if ((length ?? 0) > MAX_HELLO) {
    return "refuse";
  }
  return length === null || opening.bytes.length < length
    ? "wait"
    : opening.bytes;
}

/** The visitor's socket and the Mac's stream, each side read only as fast as the other takes it; `moved` on each chunk. */
async function pipe(
  socket: Socket,
  first: Buffer,
  { recv, send }: RelayBiStream,
  moved: () => void
) {
  let ended = false;
  let gone = socket.destroyed;
  const isGone = () => gone;
  socket.on("end", () => {
    ended = true;
    void settleTeardown(send.finish());
  });
  // The visitor gone: the Mac's side is stopped, so the read below ends instead of waiting on a socket that is no more.
  const stop = () => {
    gone = true;
    if (!ended) {
      void settleTeardown(send.reset(0n));
    }
    void settleTeardown(recv.stop(0n));
  };
  socket.on("close", stop);
  // The visitor left while the Mac was dialed: nothing to carry.
  if (gone) {
    stop();
    return;
  }
  await send.writeAll([...first]);
  const forwardChunk = async (chunk: Buffer) => {
    try {
      await send.writeAll([...chunk]);
      socket.resume();
    } catch {
      socket.destroy();
    }
  };
  socket.on("data", (chunk: Buffer) => {
    moved();
    socket.pause();
    void forwardChunk(chunk);
  });
  socket.resume();
  try {
    for (;;) {
      const chunk = await recv.read(CHUNK);
      if (chunk.length === 0) {
        break;
      }
      moved();
      if (!(socket.write(Uint8Array.from(chunk)) || isGone())) {
        await drainedOrGone(socket);
      }
    }
    socket.end();
  } catch {
    socket.destroy();
  }
}

/** The socket's drain or its close, whichever comes first, with the other's listener taken off again. */
function drainedOrGone(socket: Socket) {
  return new Promise<void>((resolve) => {
    const done = () => {
      socket.off("drain", done);
      socket.off("close", done);
      resolve();
    };
    socket.once("drain", done);
    socket.once("close", done);
  });
}

/**
 * Port 80: Let's Encrypt's HTTP-01 challenge for a known host, asked of its Mac within `acmeWaitMs`; anything else to
 * HTTPS. Port 80 is raw TCP on Fly, so no visitor's address is known here: asks are bounded per host (a stored name,
 * never a free key) and in all; at the total the oldest ask of the host holding the most is cut short (504), so a flood
 * over a few names never shuts out another name's renewal.
 * ponytail: a flood of tokens for one name can delay that name's validation while it lasts (Let's Encrypt retries and
 * renews 30 days ahead); a per-address limit once Fly's `http` handler is proved to pass every Host with its address.
 */
export function acmeHandler(
  store: Store,
  dialer: Pick<Dialer, "stream">,
  { acmeWaitMs = ACME_WAIT_MS }: Timings = {},
  asks = slotsOf(ACME_PER_HOST, ACME_IN_FLIGHT)
) {
  return async (req: Pick<Request, "headers" | "signal" | "url">) => {
    // A scanner's raw request line (a bare path, no Host) parses against a stand-in, then has no host to answer for.
    const url = new URL(req.url, "http://no-host.invalid");
    const host =
      (req.headers.get("host") ?? url.hostname).split(":")[0]?.toLowerCase() ??
      "";
    if (!host || host === "no-host.invalid") {
      return new Response("no host", { status: 400 });
    }
    const token = ACME_TOKEN.exec(url.pathname)?.[1];
    if (token === undefined || token === "") {
      return Response.redirect(
        `https://${host}${url.pathname}${url.search}`,
        301
      );
    }
    const macId = store.macOfHost(nameOfHost(host), host);
    if (macId === null || macId === "") {
      return new Response("unknown", { status: 404 });
    }
    const pushedOut = new AbortController();
    const slot = asks.take(host, () => pushedOut.abort());
    if (!slot) {
      return new Response("busy", { status: 503 });
    }
    const signal = AbortSignal.any([
      req.signal,
      pushedOut.signal,
      AbortSignal.timeout(acmeWaitMs),
    ]);
    let stream: RelayBiStream | undefined;
    const ask = async () => {
      stream = await dialer.stream(macId, ACME_ALPN);
      await stream.send.writeAll([...Buffer.from(`${host}\n${token}`)]);
      await stream.send.finish();
      return Buffer.from(await stream.recv.readToEnd(1024)).toString("utf8");
    };
    const slow = new Promise<never>((_, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error(String(signal.reason))
          );
        },
        { once: true }
      );
    });
    try {
      const answer = await Promise.race([ask(), slow]);
      return answer
        ? new Response(answer, {
            headers: { "content-type": "application/octet-stream" },
          })
        : new Response("unknown", { status: 404 });
    } catch {
      if (!signal.aborted) {
        return new Response("Mac offline", { status: 502 });
      }
      if (stream !== undefined) {
        void settleTeardown(stream.send.reset(0n));
        void settleTeardown(stream.recv.stop(0n));
      }
      return new Response("Mac slow", { status: 504 });
    } finally {
      slot.release();
    }
  };
}

type Desk = ReturnType<typeof signupDesk>;

/**
 * Macs' requests on `life/signup/1`: one JSON request per stream, one JSON answer, the Mac known by its key. A Mac's key
 * is free to make, so connections are slots: 4 per key, `MAX_MACS` in all, the idlest closed for a new one, each closed
 * after `lifetimeMs`.
 */
export async function serveSignups(
  endpoint: SignupEndpoint,
  desk: { answer: (raw: unknown, macId: string) => Promise<unknown> },
  { lifetimeMs = SIGNUP_LIFETIME_MS }: Timings = {},
  slots = slotsOf(PER_MAC, MAX_MACS)
) {
  let waiting = 0;
  for (;;) {
    const incoming = await endpoint.acceptNext();
    if (!incoming) {
      return;
    }
    const held: Held = { isClosed: false };
    const close = () => {
      held.isClosed = true;
      held.connection?.close(0n, [...Buffer.from("closed")]);
    };
    // Its Mac's key is known only after the handshake: until then the slot has a key of its own.
    waiting += 1;
    const slot = slots.take(`waiting ${waiting}`, close);
    if (!slot) {
      void settleTeardown(incoming.refuse());
      continue;
    }
    const timer = setTimeout(close, lifetimeMs);
    const runMac = async () => {
      try {
        await serveMac(incoming, desk, slot, held);
      } catch {
        // The Mac left, or its time was up: nothing to do.
      } finally {
        clearTimeout(timer);
        slot.release();
      }
    };
    void runMac();
  }
}

interface Held {
  connection?: SignupConnection;
  isClosed: boolean;
}

async function serveMac(
  incoming: SignupIncoming,
  desk: { answer: (raw: unknown, macId: string) => Promise<unknown> },
  slot: Slot,
  held: Held
) {
  const connection = await (await incoming.accept()).connect();
  held.connection = connection;
  if (held.isClosed) {
    connection.close(0n, [...Buffer.from("closed")]);
    return;
  }
  const macId = connection.remoteId().toString();
  if (!slot.rekey(macId)) {
    connection.close(429n, [...Buffer.from("too many connections")]);
    return;
  }
  const closed = settleTeardown(connection.closed());
  let inFlight = 0;
  let freed: () => void = () => undefined;
  const waitSlot = () =>
    new Promise<void>((resolve) => {
      freed = resolve;
    });
  const onStreamDone = () => {
    inFlight -= 1;
    freed();
  };
  for (;;) {
    if (inFlight >= STREAMS_PER_CONNECTION) {
      await Promise.race([waitSlot(), closed]);
    }
    const stream = await connection.acceptBi();
    inFlight += 1;
    const runStream = async () => {
      try {
        await answerStream(stream, desk, macId, slot);
      } finally {
        onStreamDone();
      }
    };
    void runStream();
  }
}

/**
 * One request answered; a request that isn't JSON, or a failure, is answered `refused`. The slot is busy only once the
 * request is read, so streams that never send leave their connection closable for a new one.
 */
async function answerStream(
  { recv, send }: SignupStream,
  desk: { answer: (raw: unknown, macId: string) => Promise<unknown> },
  macId: string,
  slot: Slot
) {
  let answer: unknown;
  try {
    const text = Buffer.from(await recv.readToEnd(REQUEST_BYTES)).toString(
      "utf8"
    );
    slot.busy(1);
    try {
      answer = await desk.answer(JSON.parse(text), macId);
    } finally {
      slot.busy(-1);
    }
  } catch {
    answer = { error: "refused" };
  }
  try {
    await send.writeAll?.([...Buffer.from(JSON.stringify(answer))]);
    await send.finish?.();
  } catch {
    if (send.reset !== undefined) {
      await settleTeardown(send.reset(0n));
    }
  }
}

/** The relay's process: the iroh endpoint by its own key, 443, 80. Its iroh id is what Life.app pins. */
async function main() {
  const iroh = await import("@number0/iroh");
  const { Endpoint: EndpointClass, presetMinimal, RelayMode } = iroh;
  const store = openStore(process.env.STORE_PATH ?? "/data/relay.sqlite");
  const dns = porkbunDns(
    need("PORKBUN_API_KEY"),
    need("PORKBUN_SECRET_API_KEY")
  );
  const rawAndroidAppId = envOf("ANDROID_APP_ID")?.trim();
  const androidAppId =
    rawAndroidAppId !== undefined && rawAndroidAppId !== ""
      ? rawAndroidAppId
      : undefined;
  const androidSignerEnv = envOf("ANDROID_SIGNER_SHA256")?.trim();
  const androidSigners =
    androidSignerEnv !== undefined && androidSignerEnv !== ""
      ? androidSignerEnv.split(",").map((part) => {
          const hex = part.trim();
          if (!/^[0-9a-f]{64}$/i.test(hex)) {
            throw new Error("ANDROID_SIGNER_SHA256 must be 64-char hex");
          }
          return Buffer.from(hex, "hex");
        })
      : undefined;
  let closeMac: (macId: string) => void = () => undefined;
  const alertNewName = newNameAlertOf(envOf);
  const desk = signupDesk({
    androidAppId,
    androidSigners,
    appId: need("APP_ID"),
    closeMac: (macId) => closeMac(macId),
    dns,
    onNewName: (added) => {
      void alertNewName(added);
    },
    secret: Buffer.from(need("RELAY_SECRET"), "hex"),
    store,
  });
  const builder = EndpointClass.builder();
  presetMinimal(builder);
  builder.relayMode(RelayMode.customFromUrls([IROH_RELAY]));
  builder.secretKey([...Buffer.from(need("RELAY_KEY"), "hex")]);
  builder.alpns([SIGNUP_ALPN]);
  // Held for the process's life: an endpoint the engine collected fails mid-read (M0).
  const endpoint = await builder.bind();
  retainedEndpoints.push(endpoint);
  const dialer = macDialer(endpoint, iroh);
  closeMac = (macId) => {
    dialer.close(macId);
  };
  serveTls(store, dialer).listen(443);
  Bun.serve({ fetch: acmeHandler(store, dialer), port: 80 });
  const adminSecret = envOf("RELAY_ADMIN_SECRET");
  if (adminSecret !== undefined && adminSecret !== "") {
    Bun.serve({
      fetch: adminHandler({
        closeMac: (macId) => {
          dialer.close(macId);
        },
        dns,
        secret: adminSecret,
        store,
      }),
      port: ADMIN_PORT,
    });
  }
  process.stdout.write(
    `web relay for ${DOMAIN}: iroh id ${endpoint.id().toString()}\n`
  );
  await serveSignups(endpoint, desk);
}

if (import.meta.main) {
  await main();
}
