import { once } from "node:events";
import { existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import type { Incoming, RecvStream, SendStream } from "@number0/iroh";
import { SECRETS, secretIn } from "../../core/secret";
import { PUBLIC_PORT } from "./http";
import { isPairedPhone, provePairing } from "./oauth";

// The Mac link: the iPhone app reaches this Mac by its key from anywhere, with nothing to set up. Only a phone Life
// paired gets through: its first connection proves the pairing code from the Mac's QR (`life/pair/1`) and binds its
// endpoint ids, and any other id is closed before a byte reaches the connector's port on loopback. A stream is piped
// only for an id Life paired, and the port's tokens gate every route as for any other caller: the link carries
// requests, it grants nothing. iroh is loaded only here, at its start: a missing addon turns the link off, never the
// server.

/** The protocol the iPhone app opens its streams with; paired phones only, checked before the first stream. */
const ALPN = [...Buffer.from("life/1")];
/** The protocol a phone proves the pairing code on, before it is piped anything: one stream, the proof read whole. */
export const PAIR_ALPN = [...Buffer.from("life/pair/1")];
/** How large the proof may be: the code's line, then one endpoint id per process of the phone (64 bytes each). */
const PROOF_BYTES = 512;
/** How long the Mac keeps a proven connection open for the phone to hang up: past it, the Mac closes it. */
const PAIR_WAIT_MS = 10_000;
/** The endpoint id's line in a proof, as the phone writes it: its key's public half, lowercase hex. */
const PHONE_ID = /^[0-9a-f]{64}$/;

/**
 * The one relay the link keeps its home on (`RelayMode.customFromUrls`), so the pairing link can name it: n0's public
 * relay in Singapore. Privacy: it carries the link until the two devices reach each other directly, and sees both
 * devices' IP addresses, their endpoint ids, when and how much is sent; never content, encrypted end to end between the
 * two keys. Public discovery is off: only a phone given the Mac's id (the pairing QR) finds it. Nothing goes to it
 * before the first pairing (no key, no endpoint); off with the connector (`connector: false` in settings).
 */
const RELAY = "https://aps1-1.relay.n0.iroh.link./";

/** What the pairing link carries for the Mac link. */
export interface MacLinkAddress {
  /** The Mac's endpoint id: the public half of its key. */
  mac: string;
  relay: string;
}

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

/** Starts the Mac link once the Mac's key exists (the first `pair --link` makes it); it ends with the process. */
export function startMacLinkOnceKeyed() {
  const started = () => {
    if (!existsSync(SECRETS.macLinkKey)) {
      return false;
    }
    startMacLink().catch((e: Error) =>
      console.error(`Life: the Mac link is off: ${e.message}`)
    );
    return true;
  };
  if (!started()) {
    const timer = setInterval(
      () => started() && clearInterval(timer),
      KEY_EVERY
    );
  }
}

async function startMacLink() {
  const { Endpoint, presetMinimal, RelayMode } = await import("@number0/iroh");
  const builder = Endpoint.builder();
  presetMinimal(builder);
  builder.relayMode(RelayMode.customFromUrls([RELAY]));
  builder.secretKey(keyBytes());
  builder.alpns([ALPN, PAIR_ALPN]);
  const endpoint = await builder.bind();
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: one accept at a time; each connection runs on its own
    const incoming = await endpoint.acceptNext();
    if (!incoming) {
      return;
    }
    carryConnection(incoming).catch(() => {
      // The phone left mid-handshake or closed its connection: nothing to do.
    });
  }
}

async function carryConnection(incoming: Incoming) {
  await handleConnection(await (await incoming.accept()).connect());
}

/**
 * What the gate needs of a connection, as the binding's `Connection` is typed: enough to test it without iroh.
 */
export interface MacLinkConnection {
  acceptBi: () => Promise<{ recv: RecvStream; send: SendStream }>;
  alpn: () => number[];
  close: (errorCode: bigint, reason: number[]) => void;
  closed: () => Promise<string>;
  remoteId: () => { toString: () => string };
}

/**
 * One connection, from its handshake: a proof on `life/pair/1` (`pairConnection`), or a phone Life paired, whose every
 * stream is piped. Any other endpoint id is closed with application code 401 and nothing is piped.
 */
export async function handleConnection(
  connection: MacLinkConnection,
  pipeTo: typeof pipe = pipe
) {
  const id = connection.remoteId().toString();
  if (Buffer.from(connection.alpn()).equals(Buffer.from(PAIR_ALPN))) {
    await pairConnection(connection, id);
    return;
  }
  if (!paired(id)) {
    connection.close(401n, [...Buffer.from("not paired")]);
    return;
  }
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: streams arrive one by one; each is piped on its own
    pipeTo(await connection.acceptBi());
  }
}

/** Whether Life paired this endpoint id; sign-in state that cannot be read is not a pairing. */
function paired(id: string) {
  try {
    return isPairedPhone(id);
  } catch {
    return false;
  }
}

/**
 * A phone's proof of the pairing code, on the one stream it opens: `ok` when it bound the ids it named, `refused`
 * otherwise. The Mac then waits for the phone to hang up (10 s at most) and closes, so the connection is never held.
 */
async function pairConnection(connection: MacLinkConnection, id: string) {
  const proof = await connection.acceptBi();
  const lines = Buffer.from(await proof.recv.readToEnd(PROOF_BYTES))
    .toString("utf8")
    .trim()
    .split("\n");
  const [code, ...siblings] = lines;
  const proved =
    !!code &&
    siblings.every((each) => PHONE_ID.test(each)) &&
    provedInState(code, [id, ...siblings]);
  await proof.send.writeAll([...Buffer.from(proved ? "ok" : "refused")]);
  await proof.send.finish();
  await waitForPhoneGone(connection);
  connection.close(0n, []);
}

/** The proof against Life's sign-in state; a failure reading it is a refusal. */
function provedInState(code: string, ids: string[]) {
  try {
    return provePairing(code, ids);
  } catch {
    return false;
  }
}

/** The phone's hang-up, or `PAIR_WAIT_MS`: never waits on it forever. */
async function waitForPhoneGone(connection: MacLinkConnection) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    connection.closed().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PAIR_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * One stream piped to `port` on loopback: the phone's bytes in, the port's answer back, each side read only as fast as
 * the other takes it. The answer's end finishes the stream; a failure on either side resets both.
 */
export async function pipe(
  { recv, send }: { recv: RecvStream; send: SendStream },
  port = PUBLIC_PORT
) {
  const socket = connect({ host: "127.0.0.1", port });
  try {
    await once(socket, "connect");
    toPort(recv, socket).catch((e: Error) => socket.destroy(e));
    for await (const chunk of socket) {
      await send.writeAll([...(chunk as Buffer)]);
    }
    await send.finish();
    // Answered: whatever the phone still sends is not read.
    await recv.stop(0n).catch(() => undefined);
  } catch {
    socket.destroy();
    await send.reset(0n).catch(() => undefined);
    await recv.stop(0n).catch(() => undefined);
  }
}

/**
 * The phone's bytes to the port, each read once the port took the last. The socket is never half-closed after them:
 * Bun's server could take that for a caller gone; it closes it after its answer (the phone asks `Connection: close`).
 */
async function toPort(recv: RecvStream, socket: Socket) {
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: one chunk at a time is the backpressure
    const chunk = await recv.read(CHUNK);
    if (chunk.length === 0) {
      return;
    }
    await new Promise<void>((resolve, reject) =>
      socket.write(Uint8Array.from(chunk), (e) => (e ? reject(e) : resolve()))
    );
  }
}
