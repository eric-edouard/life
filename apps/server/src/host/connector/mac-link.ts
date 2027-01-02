import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { connect, Socket } from "node:net";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";

import type {
  MacRequest,
  RelayAnswer as RelayAnswerType,
} from "@life/web-relay/wire";
import { RelayAnswer } from "@life/web-relay/wire";
import type {
  Incoming,
  Endpoint as IrohEndpoint,
  RecvStream,
  SendStream,
  WatchHandle,
} from "@number0/iroh";

import { isMeasuredCopy } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SECRETS, secretIn } from "../../core/secret";
import type { MacLinkAddress } from "./connector-http";
import { PUBLIC_PORT, WEB_PORT } from "./connector-http";
import { linkChecks, linkGrant } from "./link-admission";
import { provePairing } from "./oauth";
import { readOAuthState } from "./oauth-store";
import type { Stored } from "./oauth-store";
import {
  handlePeerConnection,
  handlePeerPairConnection,
  PEER_ALPN,
  PEER_PAIR_ALPN,
} from "./peer-link";

// The Mac link: the iPhone app reaches this Mac by its key from anywhere, with nothing to set up. Only a phone or Mac app Life
// paired gets through: its first connection proves the pairing code from the Mac's QR (`life/pair/1`) and binds its
// endpoint ids, and any other id is closed before a byte reaches the connector's port on loopback. A stream is piped
// only for an id Life paired, and the port's tokens gate every route as for any other caller: the link carries
// requests, it grants nothing. iroh is loaded only here, at its start: a missing addon turns the link off, never the
// server.
//
// The web relay (`apps/web-relay`) is let in too, by its pinned id alone and only on its two protocols: `life/web/1`,
// each stream a visitor's TLS piped unopened to the web address's TLS port, and `life/acme/1`, Let's Encrypt's HTTP-01
// token answered from memory (`acmeAnswers`). Nothing else of the Mac is reachable from it.

/** The protocol the iPhone app opens its streams with; paired clients only, checked before each stream. */
const ALPN = [...Buffer.from("life/1")];
/** The protocol a phone proves the pairing code on, before it is piped anything: one stream, the proof read whole. */
export const PAIR_ALPN = [...Buffer.from("life/pair/1")];
/** The web relay's protocols: a visitor's TLS on its stream, and Let's Encrypt's HTTP-01 challenge. */
const WEB_ALPN = [...Buffer.from("life/web/1")];
const ACME_ALPN = [...Buffer.from("life/acme/1")];
/** The web relay's iroh id (`relay.hostedbyme.app`), the only one let in on its protocols. */
export const WEB_RELAY_ID =
  "6394f1cf329c6a087cea52b1307f3e53b71e365950dd81126a03fd5344ff8a69";
/** Each HTTP-01 token's key authorization while an order waits on it, by token (`host/http/web-address.ts` sets them). */
export const acmeAnswers = new Map<string, string>();
/** How large the relay's ACME question may be: the host's line, then the token's. */
const ACME_BYTES = 512;
/** How large the proof may be: the code's line, then one endpoint id per process of the phone (64 characters each). */
const PROOF_BYTES = 512;
/** How long the Mac keeps a proven connection open for the phone to hang up: past it, the Mac closes it. */
const PAIR_WAIT_MS = 10_000;
/** The endpoint id's line in a proof, as iroh writes it: its key's public half, 64 lowercase hex characters. */
const PHONE_ID = /^[0-9a-f]{64}$/;

/**
 * The one relay the link keeps its home on (`RelayMode.customFromUrls`), so the pairing link can name it: n0's public
 * relay in Singapore. Privacy: it carries the link until the two devices reach each other directly, and sees both
 * devices' IP addresses, their endpoint ids, when and how much is sent; never content, encrypted end to end between the
 * two keys. Public discovery is off: only a phone given the Mac's id (the pairing QR) finds it. Nothing goes to it
 * before the first pairing (no key, no endpoint); off with the connector (`connector.off: true` in settings).
 */
export const RELAY = "https://aps1-1.relay.n0.iroh.link./";

/** A stream's bytes in one read at most. */
const CHUNK = 64 * 1024;
/** How often the server looks for the key the first pairing makes. */
const KEY_EVERY = 5000;

/** The Mac link's address, the Mac's key made if this is the first pairing. */
export async function macLinkAddress(): Promise<MacLinkAddress> {
  const { SecretKey } = await import("@number0/iroh");
  return {
    mac: SecretKey.fromBytes(keyBytes()).public().toString(),
    relay: RELAY,
  };
}

const keyBytes = () => [...Buffer.from(secretIn("macLinkKey"), "hex")];

const PKCS8_ED25519_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex"
);
const MAC_LINK_HEX = /^[0-9a-f]{64}$/;
const SIGNUP_ALPN = [...Buffer.from("life/signup/1")];
const RELAY_ANSWER_BYTES = 16 * 1024;
const RELAY_ASK_TIMEOUT_MS = 10_000;

/**
 * Signs `payload` with this host's Ed25519 Mac-link key (without minting a new key if absent).
 * Returns `{ macId, signature }` (64-hex public id + base64 Ed25519 signature) or `null` when unkeyed.
 */
export function signWithMacLinkKey(
  payload: string | ((macId: string) => string),
  keyPath = SECRETS.macLinkKey
): { macId: string; signature: string } | null {
  if (!existsSync(keyPath)) {
    return null;
  }
  const hex = readFileSync(keyPath, "utf8").trim();
  if (!MAC_LINK_HEX.test(hex)) {
    return null;
  }
  const privKey = createPrivateKey({
    format: "der",
    key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(hex, "hex")]),
    type: "pkcs8",
  });
  const pubDer = createPublicKey(privKey).export({
    format: "der",
    type: "spki",
  });
  const macId = pubDer.subarray(-32).toString("hex");
  const message = typeof payload === "function" ? payload(macId) : payload;
  const signature = sign(null, Buffer.from(message, "utf8"), privKey).toString(
    "base64"
  );
  return { macId, signature };
}

/**
 * Sends one JSON request to the web relay on `life/signup/1`.
 * Uses the running gateway's bound endpoint when active, or binds a short-lived one-shot client endpoint
 * (closed in `finally`) when invoked from a standalone CLI command like `bun life move resume`.
 */
export async function askWebRelay(
  request: MacRequest,
  {
    keyPath = SECRETS.macLinkKey,
    timeoutMs = RELAY_ASK_TIMEOUT_MS,
  }: { keyPath?: string; timeoutMs?: number } = {}
): Promise<RelayAnswerType> {
  const { Endpoint, EndpointAddr, EndpointId, presetMinimal, RelayMode } =
    await import("@number0/iroh");
  let temporary: IrohEndpoint | undefined;
  const endpoint =
    bound !== undefined
      ? await bound
      : await (async () => {
          const builder = Endpoint.builder();
          presetMinimal(builder);
          builder.relayMode(macLinkRelayModeOf(RelayMode));
          builder.secretKey([
            ...Buffer.from(secretIn("macLinkKey", keyPath), "hex"),
          ]);
          temporary = await builder.bind();
          return temporary;
        })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = async (): Promise<RelayAnswerType> => {
      const connection = await endpoint.connect(
        new EndpointAddr(EndpointId.fromString(WEB_RELAY_ID), RELAY),
        SIGNUP_ALPN
      );
      try {
        const { recv, send } = await connection.openBi();
        await send.writeAll([...Buffer.from(JSON.stringify(request))]);
        await send.finish();
        return RelayAnswer.parse(
          JSON.parse(
            Buffer.from(await recv.readToEnd(RELAY_ANSWER_BYTES)).toString(
              "utf8"
            )
          )
        );
      } finally {
        connection.close(0n, []);
      }
    };
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("web relay request timed out")),
        timeoutMs
      );
      timer.unref();
    });
    return await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
    await temporary?.close().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "mac-link.relay-close" });
    });
  }
}

let bound: Promise<IrohEndpoint> | undefined;
let startedLoop = false;
let keyPollTimer: ReturnType<typeof setInterval> | undefined;
/** The bound endpoint's relay watch (`bindMacLink`). */
let relayWatch: WatchHandle | undefined;

/** Starts the single Mac link loop once, returning the initial/current bind promise. Idempotent across callers. */
function launchMacLinkLoop(): Promise<IrohEndpoint> {
  if (bound) {
    return bound;
  }
  if (keyPollTimer !== undefined) {
    clearInterval(keyPollTimer);
    keyPollTimer = undefined;
  }
  let resolveInitial!: (p: Promise<IrohEndpoint>) => void;
  let rejectInitial!: (e: unknown) => void;
  const initial = new Promise<IrohEndpoint>((resolve, reject) => {
    resolveInitial = (p) => {
      void p.then(resolve, reject);
    };
    rejectInitial = reject;
  });
  bound = initial;
  if (!startedLoop) {
    startedLoop = true;
    startMacLink(resolveInitial).catch((error: unknown) => {
      rejectInitial(error);
      log("run.error", { ...errorOf(error), step: "mac-link.start" });
    });
  }
  return bound;
}

/** Starts the Mac link once the Mac's key exists (the first `pair --link` or peer pair makes it); it ends with the process. */
export function startMacLinkOnceKeyed() {
  const started = () => {
    if (startedLoop || bound !== undefined) {
      return true;
    }
    if (!existsSync(SECRETS.macLinkKey)) {
      return false;
    }
    launchMacLinkLoop().catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "mac-link.start" })
    );
    return true;
  };
  if (!started()) {
    keyPollTimer = setInterval(() => {
      if (started() && keyPollTimer !== undefined) {
        clearInterval(keyPollTimer);
        keyPollTimer = undefined;
      }
    }, KEY_EVERY);
  }
}

/** Ensures the Mac link is keyed and bound immediately (e.g. for peer pairing before a phone is paired). */
export function ensureMacLinkStarted(): Promise<IrohEndpoint> {
  if (!existsSync(SECRETS.macLinkKey)) {
    keyBytes();
  }
  return launchMacLinkLoop();
}

async function startMacLink(
  onInitialBind?: (binding: Promise<IrohEndpoint>) => void
) {
  // A missing addon turns the link off here, once: only a bound endpoint that later closes is bound again.
  const iroh = await import("@number0/iroh");
  let handedInitial = false;
  await keepMacLinkBound({
    bind: () => bindMacLink(iroh),
    carry: carryConnection,
    onBind: (binding) => {
      bound = binding;
      if (!handedInitial && onInitialBind) {
        handedInitial = true;
        onInitialBind(binding);
      }
    },
  });
}

/** The first wait before the Mac link binds again after its endpoint closed; it doubles while binds keep failing. */
export const REBIND_FIRST_MS = 1000;
/** The longest wait between two binds. */
export const REBIND_MAX_MS = 60_000;

/** Awaits connection or stream teardown whose rejection only means the peer already closed it. */
async function ignorePeerClosed(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch {
    // Peer already disconnected or closed the stream.
  }
}

/** What `keepMacLinkBound` needs of an endpoint: its next caller, and closing it. */
export interface AcceptingEndpoint<I> {
  acceptNext: () => Promise<I | null>;
  close: () => Promise<void>;
}

/**
 * Keeps the Mac link bound for the life of the process. An endpoint that closes (`acceptNext` gives `null`, or throws)
 * is closed for good, logged (`mac-link.closed`) and bound again with the same key, after a wait that doubles from
 * `REBIND_FIRST_MS` to `REBIND_MAX_MS` until an endpoint carries a caller, which resets it. Without this, one closed
 * endpoint left the phone and the web address unreachable until the gateway restarted (#3250).
 */
export async function keepMacLinkBound<I, E extends AcceptingEndpoint<I>>({
  bind,
  carry,
  onBind,
  wait = (ms) => Bun.sleep(ms),
  isStopped = () => false,
}: {
  bind: () => Promise<E>;
  carry: (incoming: I) => Promise<void>;
  onBind: (binding: Promise<E>) => void;
  wait?: (ms: number) => Promise<void>;
  isStopped?: () => boolean;
}) {
  let delay = REBIND_FIRST_MS;
  while (!isStopped()) {
    const binding = bind();
    onBind(binding);
    let endpoint: E | undefined;
    try {
      endpoint = await binding;
      for (
        let incoming = await endpoint.acceptNext();
        incoming !== null;
        incoming = await endpoint.acceptNext()
      ) {
        // Only an endpoint that carried a caller resets the wait: one that dies at once keeps backing off.
        delay = REBIND_FIRST_MS;
        // The phone left mid-handshake or closed its connection: nothing to do.
        void ignorePeerClosed(carry(incoming));
      }
      log("run.error", {
        error: "the endpoint closed",
        errorType: "Closed",
        step: "mac-link.closed",
      });
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "mac-link.closed" });
    }
    await endpoint
      ?.close()
      .catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "mac-link.close" })
      );
    await wait(delay);
    delay = Math.min(delay * 2, REBIND_MAX_MS);
  }
}

/** Relay mode for the Mac link: disabled in measured copies so zero UDP/relay traffic leaves the host. */
export const macLinkRelayModeOf = <T>(
  relayMode: { customFromUrls: (urls: string[]) => T; disabled: () => T },
  measured = isMeasuredCopy()
): T => (measured ? relayMode.disabled() : relayMode.customFromUrls([RELAY]));

async function bindMacLink({
  Endpoint,
  presetMinimal,
  RelayMode,
}: typeof import("@number0/iroh")) {
  const builder = Endpoint.builder();
  presetMinimal(builder);
  builder.relayMode(macLinkRelayModeOf(RelayMode));
  builder.secretKey(keyBytes());
  builder.alpns([
    ALPN,
    PAIR_ALPN,
    WEB_ALPN,
    ACME_ALPN,
    PEER_PAIR_ALPN,
    PEER_ALPN,
  ]);
  const endpoint = await builder.bind();
  // Kept: a dropped handle stops the watch. Beside the phone's `maclink.dial_failed`, a burst of these lines says the
  // Mac's side was cut off. No state is logged: iroh still names the relay while its connection is down (1.2.0).
  try {
    relayWatch
      ?.stop()
      .catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "mac-link.watch" })
      );
    relayWatch = endpoint.watchHomeRelay(() => log("mac-link.relay_changed"));
  } catch (error) {
    // The link works without its log.
    log("run.error", { ...errorOf(error), step: "mac-link.watch" });
  }
  return endpoint;
}

async function carryConnection(incoming: Incoming) {
  await handleConnection(await (await incoming.accept()).connect());
}

/**
 * What the gate needs of a connection, as the binding's `Connection` is typed: enough to test it without iroh.
 */
export interface MacLinkStream extends PipeStream {
  recv: Pick<RecvStream, "read" | "readToEnd" | "stop">;
}

export interface MacLinkConnection {
  acceptBi: () => Promise<MacLinkStream>;
  alpn: () => number[];
  close: (errorCode: bigint, reason: number[]) => void;
  closed: () => Promise<string>;
  paths?: () => {
    remoteAddr?: string;
    isIp: boolean;
    isRelay: boolean;
    isSelected: boolean;
  }[];
  remoteId: () => { toString: () => string };
}

/**
 * One connection, from its handshake: a proof on `life/pair/1` (`pairConnection`), or a phone Life paired, whose every
 * stream is piped. Any other endpoint id is closed with application code 401 and nothing is piped. A gate that cannot
 * read Life's sign-in state closes with code 0 (never 401), throws, and pipes nothing.
 */
export async function handleConnection(
  connection: MacLinkConnection,
  pipeTo: typeof pipe = pipe
) {
  const id = connection.remoteId().toString();
  const alpn = Buffer.from(connection.alpn());
  if (
    alpn.equals(Buffer.from(WEB_ALPN)) ||
    alpn.equals(Buffer.from(ACME_ALPN))
  ) {
    if (id !== WEB_RELAY_ID) {
      connection.close(401n, [...Buffer.from("not the web relay")]);
      return;
    }
    const isWeb = alpn.equals(Buffer.from(WEB_ALPN));
    for (;;) {
      const stream = await connection.acceptBi();
      (isWeb ? pipeTo(stream, WEB_PORT) : answerAcme(stream)).catch(
        (error: unknown) => {
          log("run.error", { ...errorOf(error), step: "mac-link.web" });
        }
      );
    }
  }
  if (alpn.equals(Buffer.from(PAIR_ALPN))) {
    try {
      await pairConnection(connection, id);
    } finally {
      connection.close(0n, []);
    }
    return;
  }
  if (alpn.equals(Buffer.from(PEER_PAIR_ALPN))) {
    try {
      await handlePeerPairConnection(connection, id);
    } finally {
      connection.close(0n, []);
    }
    return;
  }
  if (alpn.equals(Buffer.from(PEER_ALPN))) {
    try {
      await handlePeerConnection(connection, id);
    } finally {
      connection.close(0n, []);
    }
    return;
  }
  let grant: string | undefined;
  try {
    grant = linkGrant(readOAuthState(), id);
  } catch (error) {
    connection.close(0n, []);
    throw error;
  }
  if (grant === undefined) {
    connection.close(401n, [...Buffer.from("not paired")]);
    return;
  }
  // Direct only on one selected path that is plainly an address's: anything else is taken for the relay.
  const isDirect = () => {
    const [path, ...others] =
      connection.paths?.().filter((p) => p.isSelected) ?? [];
    return others.length === 0 && path?.isIp === true && path.isRelay === false;
  };
  const isHere = () => {
    const paths = connection.paths?.().filter((p) => p.isSelected) ?? [];
    const path = paths[0];
    return (
      paths.length === 1 &&
      path?.isIp === true &&
      !path.isRelay &&
      path.remoteAddr !== undefined &&
      isHostAddress(path.remoteAddr)
    );
  };
  const status = { closed: false };
  const close = (code: bigint) => {
    status.closed = true;
    try {
      connection.close(code, []);
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "mac-link.close" });
    }
  };
  const check = (s: Stored) => {
    if (!status.closed && linkGrant(s, id) !== grant) {
      close(401n);
    }
  };
  linkChecks.add(check);
  const recheck = () => {
    try {
      check(readOAuthState());
    } catch {
      close(0n);
    }
  };
  // Another process may revoke an idle connection. Check again before handing over every stream.
  const timer = setInterval(recheck, 1000);
  timer.unref();
  try {
    for (;;) {
      const stream = await connection.acceptBi();
      recheck();
      if (status.closed) return;
      void pipeTo(stream, PUBLIC_PORT, undefined, isDirect, false, isHere);
    }
  } finally {
    clearInterval(timer);
    linkChecks.delete(check);
  }
}

/**
 * A phone's code, QR-only proof and endpoint ids, on the one stream it opens: `ok` when it bound the ids it named, `refused`
 * otherwise. The Mac then waits for the phone to hang up (10 s at most); the caller closes.
 */
async function pairConnection(connection: MacLinkConnection, id: string) {
  const proof = await connection.acceptBi();
  const lines = Buffer.from(await proof.recv.readToEnd(PROOF_BYTES))
    .toString("utf8")
    .trim()
    .split("\n");
  const [code, secret, ...siblings] = lines;
  const mac = secret?.startsWith("macApp:") === true;
  const proved =
    code !== undefined &&
    code !== "" &&
    siblings.every((each) => PHONE_ID.test(each)) &&
    provePairing(
      code,
      [id, ...siblings],
      undefined,
      mac ? undefined : secret,
      mac ? secret.slice(7) : undefined
    );
  await proof.send.writeAll([...Buffer.from(proved ? "ok" : "refused")]);
  await proof.send.finish();
  await waitForPhoneGone(connection);
}

/** The relay's HTTP-01 question (`host\ntoken`), answered with that token's key authorization, or nothing. */
export async function answerAcme({
  recv,
  send,
}: {
  recv: Pick<RecvStream, "readToEnd">;
  send: Pick<SendStream, "finish" | "writeAll">;
}) {
  const [, token = ""] = Buffer.from(await recv.readToEnd(ACME_BYTES))
    .toString("utf8")
    .split("\n");
  await send.writeAll([...Buffer.from(acmeAnswers.get(token) ?? "")]);
  await send.finish();
}

/** The phone's hang-up, or `PAIR_WAIT_MS`: never waits on it forever. */
async function waitForPhoneGone(connection: MacLinkConnection) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    ignorePeerClosed(connection.closed()),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PAIR_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * The loopback sockets carrying a paired phone's streams now, each as the port it left from and the port it reached, in
 * memory while the socket lives: what tells a request over the Mac link from one through the tunnel. Each says whether
 * its phone reaches this Mac directly now, or through the relay.
 */
export function isHostAddress(
  remote: string,
  interfaces = networkInterfaces()
) {
  const match =
    /^(?:\[([a-fA-F0-9:]+)(?:%([\w.-]+))?\]|([0-9.]+)):[0-9]+$/u.exec(remote);
  const ip = match?.[1] ?? match?.[3];
  const zone = match?.[2];
  // Two networks can each have the same link-local address, so it counts only on the interface it names.
  return (
    ip !== undefined &&
    Object.entries(interfaces).some(
      ([name, rows]) =>
        rows?.some(
          (row) =>
            row.address === ip &&
            (row.family !== "IPv6" ||
              (zone === undefined
                ? row.scopeid === 0
                : zone === name || zone === String(row.scopeid)))
        ) === true
    )
  );
}
const phoneSockets = new Map<
  string,
  { isDirect: () => boolean; isHere: () => boolean }
>();
export function isHostWindowLink(server: unknown, request: Request) {
  try {
    return phoneSocketUnder(server, request)?.isHere() === true;
  } catch {
    return false;
  }
}
const phoneSocketOf = (from: number, to: number) => `${from}>${to}`;

/** The live loopback socket of a paired phone's stream that `request` came on, if it did. */
function phoneSocketUnder(server: unknown, request: Request) {
  const port = hasPeers(server) ? server.port : undefined;
  const peer = hasPeers(server) ? server.requestIP(request) : undefined;
  return port !== undefined && peer?.address === "127.0.0.1"
    ? phoneSockets.get(phoneSocketOf(peer.port, port))
    : undefined;
}

/**
 * Whether `request`, as `server` took it, came over the Mac link: its peer is a live loopback socket of a paired
 * phone's stream. False for a tunnel, a local caller, a visitor of the web address and an unknown peer.
 */
export const isOverMacLink = (server: unknown, request: Request): boolean =>
  phoneSocketUnder(server, request) !== undefined;

/**
 * Asks, at each call, whether the phone that sent `request` over the Mac link reaches this Mac with nothing in between.
 * A path that can't be read is taken for the relay's.
 */
export function directOverMacLink(
  server: unknown,
  request: Request
): () => boolean {
  const isDirect = phoneSocketUnder(server, request)?.isDirect;
  return () => {
    try {
      return isDirect?.() ?? false;
    } catch {
      return false;
    }
  };
}

/** Bun's server, as Hono hands it to a route; none on a request no listener took. */
const hasPeers = (
  server: unknown
): server is Pick<Bun.Server<undefined>, "port" | "requestIP"> =>
  typeof server === "object" && server !== null && "requestIP" in server;

/** The subset of an iroh stream `pipe` uses, so callers and tests need no native binding. */
export interface PipeStream {
  recv: Pick<RecvStream, "read" | "stop">;
  send: Pick<SendStream, "finish" | "reset" | "writeAll"> &
    Partial<Pick<SendStream, "stopped">>;
}

/**
 * One stream piped to `port` on loopback: the peer's bytes in, the port's answer back, each side read only as fast as
 * the other takes it. The answer's end finishes the stream; a failure on either side resets both, but for a port that
 * answers and hangs up before it took the whole body (a refused upload): its answer still reaches the phone.
 */
export async function pipe(
  { recv, send }: PipeStream,
  port = PUBLIC_PORT,
  connectPort: (target: number) => Duplex = (target: number): Duplex =>
    connect({ host: "127.0.0.1", port: target }),
  isDirect: () => boolean = () => false,
  isWeb = port === WEB_PORT,
  isHere: () => boolean = () => false
) {
  const socket = connectPort(port);
  const phone = { isBodyWhole: false, isLost: false };
  let isAnswered = false;
  let carried: string | undefined;
  try {
    await once(socket, "connect");
    // Before a byte is written, so no request is read before its socket is known.
    if (!isWeb && socket instanceof Socket && socket.localPort !== undefined) {
      carried = phoneSocketOf(socket.localPort, port);
      phoneSockets.set(carried, { isDirect, isHere });
    }
    // A GET may have reached EOF long before the first byte of its answer.
    // STOP_SENDING cancels that wait. Raw TLS owns its half-close separately.
    if (!isWeb) {
      const lost = () => {
        if (socket.destroyed) return;
        phone.isLost = true;
        socket.destroy(new Error("phone stopped receiving"));
      };
      void send.stopped?.().then((code) => {
        if (code !== null) lost();
      }, lost);
    }
    toPort(recv, socket, isWeb)
      .then((isWhole) => {
        phone.isBodyWhole = isWhole;
      })
      .catch((e: unknown) => {
        phone.isLost = true;
        socket.destroy(e instanceof Error ? e : new Error(String(e)));
      });
    try {
      for await (const chunk of socket) {
        const bytes =
          chunk instanceof Uint8Array
            ? chunk
            : Buffer.from(typeof chunk === "string" ? chunk : "");
        await send.writeAll([...bytes]).catch((e: unknown) => {
          phone.isLost = true;
          throw e;
        });
        isAnswered = true;
      }
    } catch (error) {
      // A port that hangs up on an unread body resets the socket, after its answer.
      if (isWeb || !isAnswered || phone.isBodyWhole || phone.isLost) {
        throw error;
      }
    }
    if (!(isAnswered || isWeb || phone.isBodyWhole)) {
      throw new Error("the port hung up without an answer");
    }
    await send.finish();
    // Answered: whatever the peer still sends is not read.
    if (!phone.isBodyWhole) {
      await ignorePeerClosed(recv.stop(0n));
    }
  } catch {
    await Promise.all([
      ignorePeerClosed(send.reset(0n)),
      phone.isBodyWhole ? Promise.resolve() : ignorePeerClosed(recv.stop(0n)),
    ]);
  } finally {
    if (carried !== undefined) {
      phoneSockets.delete(carried);
    }
    socket.destroy();
  }
}

/**
 * The peer's bytes to the port, each read once the port took the last. Plain HTTP on `PUBLIC_PORT` is never
 * half-closed after them (Bun's server could take that for a caller gone; it closes after its answer because the phone
 * asks `Connection: close`). Raw TLS on `WEB_PORT` (`isHalfClosed`) half-closes on EOF so keep-alive sockets tear down
 * cleanly when the visitor hangs up instead of leaking loopback sockets and relay streams. False when the port stopped
 * taking them: its answer, if any, is still to be read.
 */
async function toPort(
  recv: PipeStream["recv"],
  socket: Duplex,
  isHalfClosed: boolean
): Promise<boolean> {
  for (;;) {
    const chunk = await recv.read(CHUNK);
    if (chunk.length === 0) {
      if (isHalfClosed) {
        socket.end();
      }
      return true;
    }
    const isTaken = await new Promise<boolean>((resolve) => {
      socket.write(Uint8Array.from(chunk), (e) => {
        resolve(!e);
      });
    });
    if (!isTaken) {
      return false;
    }
  }
}
