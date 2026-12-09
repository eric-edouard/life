import { createServer, type Socket } from "node:net";
import type { Connection, Endpoint, Incoming } from "@number0/iroh";

type Iroh = typeof import("@number0/iroh");

import { porkbunDns } from "./dns";
import { DOMAIN, nameOfHost } from "./names";
import { signupDesk } from "./signup";
import { helloLengthOf, MAX_HELLO, sniOf } from "./sni";
import { openStore, type Store } from "./store";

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
/** Macs connected for sign-up at once, and connections one Mac key may hold: past either, a new one is refused. */
const MAX_MACS = 500;
const PER_MAC = 4;
const ACME_TOKEN = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]{16,128})$/;

const need = (key: string) => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is not set`);
  }
  return value;
};

/** The relay's iroh endpoint and the open connection to each Mac it reached. */
export function macDialer(
  endpoint: Endpoint,
  { EndpointAddr, EndpointId }: Pick<Iroh, "EndpointAddr" | "EndpointId">
) {
  const open = new Map<string, Promise<Connection>>();
  const connectionTo = (macId: string, alpn: number[]) => {
    const key = `${macId} ${Buffer.from(alpn)}`;
    let connection = open.get(key);
    if (!connection) {
      connection = endpoint.connect(
        new EndpointAddr(EndpointId.fromString(macId), IROH_RELAY),
        alpn
      );
      open.set(key, connection);
      connection
        .then((c) => c.closed())
        .catch(() => undefined)
        .finally(() => open.delete(key));
    }
    return connection;
  };
  return {
    /** A new stream to the Mac on `alpn`, over its open connection or a fresh one if that one failed. */
    async stream(macId: string, alpn: number[]) {
      try {
        return await (await connectionTo(macId, alpn)).openBi();
      } catch {
        open.delete(`${macId} ${Buffer.from(alpn)}`);
        return await (await connectionTo(macId, alpn)).openBi();
      }
    },
  };
}

type Dialer = ReturnType<typeof macDialer>;

/** One visitor on 443: the ClientHello read whole, routed by its name, then both ways piped unopened. */
export function serveTls(store: Store, dialer: Dialer) {
  return createServer((socket) => {
    let hello = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), HELLO_WAIT_MS);
    socket.setTimeout(IDLE_MS, () => socket.destroy());
    const onData = async (chunk: Buffer) => {
      hello = Buffer.concat([hello, chunk]);
      const length = helloLengthOf(hello);
      if (length === null || hello.length < length) {
        if (hello.length > MAX_HELLO) {
          socket.destroy();
        }
        return;
      }
      socket.off("data", onData);
      socket.pause();
      clearTimeout(timer);
      const host = sniOf(hello);
      const macId = host && store.macOfHost(nameOfHost(host), host);
      if (!macId) {
        socket.destroy();
        return;
      }
      try {
        await pipe(socket, hello, await dialer.stream(macId, WEB_ALPN));
      } catch {
        socket.destroy();
      }
    };
    socket.on("data", onData);
    socket.on("error", () => socket.destroy());
  });
}

type BiStream = Awaited<ReturnType<Dialer["stream"]>>;

/** The visitor's socket and the Mac's stream, each side read only as fast as the other takes it. */
async function pipe(socket: Socket, first: Buffer, { recv, send }: BiStream) {
  let ended = false;
  let gone = socket.destroyed;
  socket.on("end", () => {
    ended = true;
    send.finish().catch(() => undefined);
  });
  // The visitor gone: the Mac's side is stopped, so the read below ends instead of waiting on a socket that is no more.
  const stop = () => {
    gone = true;
    if (!ended) {
      send.reset(0n).catch(() => undefined);
    }
    recv.stop(0n).catch(() => undefined);
  };
  socket.on("close", stop);
  // The visitor left while the Mac was dialed: nothing to carry.
  if (gone) {
    stop();
    return;
  }
  await send.writeAll([...first]);
  socket.on("data", (chunk: Buffer) => {
    socket.pause();
    send.writeAll([...chunk]).then(
      () => socket.resume(),
      () => socket.destroy()
    );
  });
  socket.resume();
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: one chunk at a time is the backpressure
      const chunk = await recv.read(CHUNK);
      if (chunk.length === 0) {
        break;
      }
      if (!(socket.write(Uint8Array.from(chunk)) || gone)) {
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

/** Port 80: Let's Encrypt's HTTP-01 challenge for a known host, asked of its Mac; anything else to HTTPS. */
export function acmeHandler(store: Store, dialer: Pick<Dialer, "stream">) {
  return async (req: Request) => {
    const url = new URL(req.url);
    const host =
      (req.headers.get("host") ?? url.hostname).split(":")[0]?.toLowerCase() ??
      "";
    const token = ACME_TOKEN.exec(url.pathname)?.[1];
    if (!token) {
      return Response.redirect(
        `https://${host}${url.pathname}${url.search}`,
        301
      );
    }
    const macId = store.macOfHost(nameOfHost(host), host);
    if (!macId) {
      return new Response("unknown", { status: 404 });
    }
    try {
      const { recv, send } = await dialer.stream(macId, ACME_ALPN);
      await send.writeAll([...Buffer.from(`${host}\n${token}`)]);
      await send.finish();
      const answer = Buffer.from(await recv.readToEnd(1024)).toString("utf8");
      return answer
        ? new Response(answer, {
            headers: { "content-type": "application/octet-stream" },
          })
        : new Response("unknown", { status: 404 });
    } catch {
      return new Response("Mac offline", { status: 502 });
    }
  };
}

type Desk = ReturnType<typeof signupDesk>;

/** Macs' requests on `life/signup/1`: one JSON request per stream, one JSON answer, the Mac known by its key. */
async function serveSignups(endpoint: Endpoint, desk: Desk) {
  let open = 0;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: one accept at a time; each connection runs on its own
    const incoming = await endpoint.acceptNext();
    if (!incoming) {
      return;
    }
    if (open >= MAX_MACS) {
      incoming.refuse().catch(() => undefined);
      continue;
    }
    open += 1;
    serveMac(incoming, desk)
      .catch(() => {
        // The Mac left: nothing to do.
      })
      .finally(() => {
        open -= 1;
      });
  }
}

const perMac = new Map<string, number>();

async function serveMac(incoming: Incoming, desk: Desk) {
  const connection = await (await incoming.accept()).connect();
  const macId = connection.remoteId().toString();
  const held = perMac.get(macId) ?? 0;
  if (held >= PER_MAC) {
    connection.close(429n, [...Buffer.from("too many connections")]);
    return;
  }
  perMac.set(macId, held + 1);
  connection
    .closed()
    .catch(() => undefined)
    .finally(() => {
      const left = (perMac.get(macId) ?? 1) - 1;
      if (left > 0) {
        perMac.set(macId, left);
      } else {
        perMac.delete(macId);
      }
    });
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: streams arrive one by one; each is answered on its own
    answerStream(await connection.acceptBi(), desk, macId);
  }
}

/** One request answered; a request that isn't JSON, or a failure, is answered `refused`. */
async function answerStream(
  { recv, send }: BiStream,
  desk: Desk,
  macId: string
) {
  let answer: unknown;
  try {
    const text = Buffer.from(await recv.readToEnd(REQUEST_BYTES)).toString(
      "utf8"
    );
    answer = await desk.answer(JSON.parse(text), macId);
  } catch {
    answer = { error: "refused" };
  }
  try {
    await send.writeAll([...Buffer.from(JSON.stringify(answer))]);
    await send.finish();
  } catch {
    await send.reset(0n).catch(() => undefined);
  }
}

/** The relay's process: the iroh endpoint by its own key, 443, 80. Its iroh id is what Life.app pins. */
async function main() {
  const iroh = await import("@number0/iroh");
  const { Endpoint: EndpointClass, presetMinimal, RelayMode } = iroh;
  const store = openStore(process.env.STORE_PATH ?? "/data/relay.sqlite");
  const desk = signupDesk({
    appId: need("APP_ID"),
    dns: porkbunDns(need("PORKBUN_API_KEY"), need("PORKBUN_SECRET_API_KEY")),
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
  (globalThis as { relayEndpoint?: Endpoint }).relayEndpoint = endpoint;
  const dialer = macDialer(endpoint, iroh);
  const tls = serveTls(store, dialer);
  // ponytail: one cap for every visitor; per-name caps if one address ever crowds the others out.
  tls.maxConnections = 2000;
  tls.listen(443);
  Bun.serve({ fetch: acmeHandler(store, dialer), port: 80 });
  console.log(`web relay for ${DOMAIN}: iroh id ${endpoint.id()}`);
  await serveSignups(endpoint, desk);
}

if (import.meta.main) {
  await main();
}
