import { describe, expect, test as it, test } from "bun:test";
import { once } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import { connect as tcp } from "node:net";
import { ADMIN_PORT } from "./admin";
import {
  ACME_ALPN,
  acmeHandler,
  MAX_TLS,
  macDialer,
  serveSignups,
  serveTls,
  visitorSlotsOf,
  WEB_ALPN,
} from "./relay";
import { slotsOf } from "./slots";
import { openStore } from "./store";
import { helloFor } from "./test-support/hello";
import { MacRequest, RelayAnswer } from "./wire";

const mac = "a".repeat(64);
const other = "b".repeat(64);

/** A socket's close, its error included (`once` would reject on the error). */
const closed = (socket: { once: (e: "close", f: () => void) => unknown }) =>
  new Promise<void>((resolve) => socket.once("close", resolve));

const never = <T>() => new Promise<T>(() => undefined);

/** A Mac's stream as the relay sees it: what the relay sends is kept; the Mac answers `reply` once it has read `enoughBytes`. */
function fakeStream(reply: string, enoughBytes = 1) {
  const sent: Buffer[] = [];
  const limits: number[] = [];
  let answered = false;
  let ready: () => void = () => undefined;
  const enough = new Promise<void>((resolve) => {
    ready = resolve;
  });
  return {
    limits,
    sent,
    stream: {
      recv: {
        read: async () => {
          await enough;
          if (answered) {
            return [];
          }
          answered = true;
          return [...Buffer.from(reply)];
        },
        readToEnd: (limit: number) => {
          limits.push(limit);
          return Promise.resolve([...Buffer.from(reply)]);
        },
        stop: async () => undefined,
      },
      send: {
        finish: async () => undefined,
        reset: async () => undefined,
        writeAll: (bytes: number[]) => {
          sent.push(Buffer.from(bytes));
          if (Buffer.concat(sent).length >= enoughBytes) {
            ready();
          }
          return Promise.resolve();
        },
      },
    },
  };
}

/** A Mac's stream that never answers. */
const silentStream = () => ({
  recv: { read: never, readToEnd: never, stop: async () => undefined },
  send: {
    finish: async () => undefined,
    reset: async () => undefined,
    writeAll: async () => undefined,
  },
});

function storeWith(...names: string[]) {
  const store = openStore(":memory:");
  for (const [i, name] of names.entries()) {
    store.add(
      name,
      i === 0 ? mac : other,
      "https://acme-v02.api.letsencrypt.org/acme/acct/1"
    );
  }
  return store;
}

const proxyLine = (source = "203.0.113.7") =>
  Buffer.from(
    `PROXY ${source.includes(":") ? "TCP6 " : "TCP4 "}${source} ${source.includes(":") ? "2001:db8::1" : "198.51.100.1"} 51000 443\r\n`
  );

/** A relay on 443 for the test, and a visitor connecting to it. */
async function listening(server: ReturnType<typeof serveTls>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return (first?: Buffer) => {
    const socket = tcp({ host: "127.0.0.1", port });
    socket.on("error", () => undefined);
    if (first) {
      socket.write(first);
    }
    return socket;
  };
}

/** A visitor routed to its Mac: its PROXY line, a hello for `name`, then what the Mac sent back. */
async function routed(
  visit: (first?: Buffer) => Socket,
  name: string,
  source?: string
) {
  const socket = visit(
    Buffer.concat([proxyLine(source), await helloFor(`${name}.hostedbyme.app`)])
  );
  return socket;
}

const piped = () => {
  const dialed: string[] = [];
  return {
    dialed,
    dialer: {
      stream: (macId: string) => {
        dialed.push(macId);
        return Promise.resolve(silentStream() as never);
      },
    },
  };
};

/** One turn of the event loop: pending I/O and callbacks run, no time passes on purpose. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Waits until `check` holds, a loop turn at a time. */
async function until(check: () => boolean) {
  for (let i = 0; i < 20_000 && !check(); i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: polling a fake for the test
    await turn();
  }
  expect(check()).toBe(true);
}

it("relay-tls-routes-by-name: a known name's TLS bytes go to its Mac unopened, ClientHello first, and the Mac's bytes come back", async () => {
  const hello = await helloFor("sam.hostedbyme.app");
  const fake = fakeStream("server bytes", hello.length + 5);
  const dialed: string[] = [];
  const server = serveTls(storeWith("sam"), {
    stream: (macId, alpn) => {
      dialed.push(`${macId} ${Buffer.from(alpn)}`);
      return Promise.resolve(fake.stream as never);
    },
  });
  const visit = await listening(server);
  const visitor = visit(Buffer.concat([proxyLine(), hello]));
  visitor.write("after");
  const [back] = await once(visitor, "data");
  visitor.destroy();
  server.close();
  expect(dialed).toEqual([`${mac} ${Buffer.from(WEB_ALPN)}`]);
  expect(Buffer.concat(fake.sent)).toEqual(
    Buffer.concat([hello, Buffer.from("after")])
  );
  expect(String(back)).toBe("server bytes");
});

test("relay-tls-unknown-name: an unknown name is closed with nothing dialed", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(storeWith("sam"), dialer);
  const visit = await listening(server);
  await closed(await routed(visit, "nobody"));
  server.close();
  expect(dialed).toEqual([]);
});

test("relay-proxy-line-required: bytes with no PROXY line first are closed, nothing dialed", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(storeWith("sam"), dialer);
  const visit = await listening(server);
  await closed(visit(await helloFor("sam.hostedbyme.app")));
  await closed(visit(Buffer.from(`PROXY ${"x".repeat(200)}`)));
  server.close();
  expect(dialed).toEqual([]);
});

test("relay-hello-length-before-concat: a header claiming more than one record is closed at once, unread", async () => {
  const slots = slotsOf(5, 5);
  const server = serveTls(
    storeWith("sam"),
    piped().dialer,
    { helloMs: 60_000 },
    slots
  );
  const visit = await listening(server);
  // A handshake record header claiming 70,000 bytes (0x11170): closed after its 5 bytes, never waited on.
  await closed(
    visit(Buffer.concat([proxyLine(), Buffer.from([22, 3, 1, 0xff, 0xff])]))
  );
  // More than a PROXY line and one record in all is closed too.
  await closed(visit(Buffer.concat([proxyLine(), Buffer.alloc(20_000, 22)])));
  server.close();
  await until(() => slots.size === 0);
});

test("relay-hello-wait: a visitor who sends no hello in time is closed, its slot freed", async () => {
  const slots = slotsOf(5, 5);
  const server = serveTls(
    storeWith("sam"),
    piped().dialer,
    { helloMs: 30 },
    slots
  );
  const visit = await listening(server);
  await closed(visit(proxyLine()));
  await closed(visit());
  server.close();
  await until(() => slots.size === 0);
});

test("relay-tls-idle: a routed connection with nothing moving is closed", async () => {
  const server = serveTls(storeWith("sam"), piped().dialer, { idleMs: 30 });
  const visit = await listening(server);
  await closed(await routed(visit, "sam"));
  server.close();
});

test("relay-tls-hello-per-source: one source past its count of unrouted connections is closed; another is not", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(
    storeWith("sam"),
    dialer,
    {},
    visitorSlotsOf(1, 5, 10)
  );
  const visit = await listening(server);
  const waiting = visit(proxyLine("203.0.113.7"));
  await closed(visit(proxyLine("203.0.113.7")));
  const v6 = visit(proxyLine("2001:db8:0:1::5"));
  // The same /64 is the same source.
  await closed(visit(proxyLine("2001:DB8:0:1:ffff::9")));
  const elsewhere = await routed(visit, "sam", "198.51.100.20");
  await until(() => dialed.length === 1);
  for (const s of [waiting, v6, elsewhere]) {
    s.destroy();
  }
  server.close();
});

test("relay-tls-shared-egress-many-names: routed connections from one address count per name, so shared egress is not refused", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(
    storeWith("sam", "kim"),
    dialer,
    {},
    visitorSlotsOf(1, 2, 10)
  );
  const visit = await listening(server);
  const open = [
    await routed(visit, "sam"),
    await routed(visit, "kim"),
    await routed(visit, "sam"),
    await routed(visit, "kim"),
  ];
  await until(() => dialed.length === 4);
  await closed(await routed(visit, "sam"));
  expect(dialed.length).toBe(4);
  for (const s of open) {
    s.destroy();
  }
  server.close();
});

test("relay-tls-total-evicts-idlest: at the total, the connection idle longest is closed and the new one routed", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(
    storeWith("sam"),
    dialer,
    {},
    visitorSlotsOf(5, 5, 2)
  );
  const visit = await listening(server);
  const first = await routed(visit, "sam", "203.0.113.1");
  await until(() => dialed.length === 1);
  const second = await routed(visit, "sam", "203.0.113.2");
  await until(() => dialed.length === 2);
  const third = await routed(visit, "sam", "203.0.113.3");
  await closed(first);
  await until(() => dialed.length === 3);
  second.destroy();
  third.destroy();
  server.close();
});

/** Iroh's address types as the dialer uses them: a Mac's id is its own address. */
const irohStub = {
  EndpointAddr: class {} as never,
  EndpointId: { fromString: (id: string) => id } as never,
};

test("relay-dialer-total-cap: past its ceiling a new Mac is refused before any connection is made", async () => {
  let connects = 0;
  const dialer = macDialer(
    {
      connect: () => {
        connects += 1;
        return never();
      },
    } as never,
    irohStub,
    1
  );
  dialer.stream(mac, WEB_ALPN).catch(() => undefined);
  await expect(dialer.stream(other, WEB_ALPN)).rejects.toThrow(
    "too many Macs dialed"
  );
  expect(connects).toBe(1);
});

describe("relay-dialer-retry-tracked", () => {
  it("a retried dial stays counted and closable after the failed one settles", async () => {
    const closes: string[] = [];
    let connects = 0;
    const dialer = macDialer(
      {
        connect: () => {
          connects += 1;
          const n = connects;
          return Promise.resolve({
            close: () => {
              closes.push(`c${n}`);
            },
            // The failed connection settles only after the retry replaced it.
            closed: () => (n === 1 ? Bun.sleep(5) : never()),
            openBi: () =>
              n === 1 ? Promise.reject(new Error("gone")) : Promise.resolve({}),
          });
        },
      } as never,
      irohStub,
      1
    );
    await dialer.stream(mac, WEB_ALPN);
    await Bun.sleep(10);
    await expect(dialer.stream(other, WEB_ALPN)).rejects.toThrow(
      "too many Macs dialed"
    );
    dialer.close(mac);
    await Bun.sleep(0);
    expect(closes).toStrictEqual(["c2"]);
  });
});

const token = "abcdefghijklmnop_-1234";
const challenge = (host: string) =>
  new Request(`http://${host}/.well-known/acme-challenge/${token}`);

test("relay-acme-token-shape: an HTTP-01 challenge for a known name is asked of its Mac; anything else redirects to HTTPS", async () => {
  const fake = fakeStream("token.thumbprint");
  const asked: string[] = [];
  const handle = acmeHandler(storeWith("sam"), {
    stream: (_macId, alpn) => {
      asked.push(Buffer.from(alpn).toString());
      return Promise.resolve(fake.stream as never);
    },
  });
  const answer = await handle(challenge("sam.hostedbyme.app"));
  expect(await answer.text()).toBe("token.thumbprint");
  expect(asked).toEqual([Buffer.from(ACME_ALPN).toString()]);
  expect(Buffer.concat(fake.sent).toString()).toBe(
    `sam.hostedbyme.app\n${token}`
  );
  const away = await handle(new Request("http://sam.hostedbyme.app/mcp?x=1"));
  expect(away.status).toBe(301);
  expect(away.headers.get("location")).toBe(
    "https://sam.hostedbyme.app/mcp?x=1"
  );
  const short = await handle(
    new Request("http://sam.hostedbyme.app/.well-known/acme-challenge/short")
  );
  expect(short.status).toBe(301);
});

test("relay-acme-unknown-host: an unknown host is 404, nothing dialed", async () => {
  const { dialed, dialer } = piped();
  const answer = await acmeHandler(
    storeWith("sam"),
    dialer
  )(challenge("nobody.hostedbyme.app"));
  expect(answer.status).toBe(404);
  expect(dialed).toEqual([]);
});

test("relay-acme-answer-1024: the Mac's answer is read up to 1024 bytes", async () => {
  const fake = fakeStream("token.thumbprint");
  await acmeHandler(storeWith("sam"), {
    stream: () => Promise.resolve(fake.stream as never),
  })(challenge("sam.hostedbyme.app"));
  expect(fake.limits).toEqual([1024]);
});

test("relay-acme-offline: a Mac the relay cannot reach is 502", async () => {
  const answer = await acmeHandler(storeWith("sam"), {
    stream: () => Promise.reject(new Error("offline")),
  })(challenge("sam.hostedbyme.app"));
  expect(answer.status).toBe(502);
  expect(await answer.text()).toBe("Mac offline");
});

test("relay-acme-timeout: a Mac that doesn't answer in time is 504 and its slot is freed", async () => {
  const asks = slotsOf(1, 1);
  const answer = await acmeHandler(
    storeWith("sam"),
    { stream: () => Promise.resolve(silentStream() as never) },
    { acmeWaitMs: 20 },
    asks
  )(challenge("sam.hostedbyme.app"));
  expect(answer.status).toBe(504);
  expect(await answer.text()).toBe("Mac slow");
  expect(asks.size).toBe(0);
});

test("relay-acme-per-host: a name past its asks in flight is 503, and another name is still answered", async () => {
  const handle = acmeHandler(
    storeWith("sam", "kim"),
    {
      stream: (macId) =>
        Promise.resolve(
          (macId === mac
            ? silentStream()
            : fakeStream("kim.thumbprint").stream) as never
        ),
    },
    { acmeWaitMs: 60_000 },
    slotsOf(1, 10)
  );
  handle(challenge("sam.hostedbyme.app"));
  expect((await handle(challenge("sam.hostedbyme.app"))).status).toBe(503);
  expect(await (await handle(challenge("kim.hostedbyme.app"))).text()).toBe(
    "kim.thumbprint"
  );
});

test("relay-acme-flood-cannot-shut-out: with every ask held by one name, another name's ask cuts its oldest short and is answered", async () => {
  const handle = acmeHandler(
    storeWith("sam", "kim"),
    {
      stream: (macId) =>
        Promise.resolve(
          (macId === mac
            ? silentStream()
            : fakeStream("kim.thumbprint").stream) as never
        ),
    },
    { acmeWaitMs: 60_000 },
    slotsOf(2, 2)
  );
  const flood = handle(challenge("sam.hostedbyme.app"));
  handle(challenge("sam.hostedbyme.app"));
  expect(await (await handle(challenge("kim.hostedbyme.app"))).text()).toBe(
    "kim.thumbprint"
  );
  expect((await flood).status).toBe(504);
});

test("relay-acme-in-flight-cap: past the asks in flight in all, one is cut short before the new one dials", async () => {
  const { dialed, dialer } = piped();
  const asks = slotsOf(5, 1);
  const handle = acmeHandler(
    storeWith("sam", "kim"),
    dialer,
    { acmeWaitMs: 60_000 },
    asks
  );
  const first = handle(challenge("sam.hostedbyme.app"));
  handle(challenge("kim.hostedbyme.app"));
  expect((await first).status).toBe(504);
  expect(asks.size).toBe(1);
  await until(() => dialed.length === 2);
  expect(dialed).toEqual([mac, other]);
});

/** A Mac's sign-up connection as the relay sees it: streams the test hands it, and how it was closed. */
function fakeConnection(macId: string) {
  const streams: unknown[] = [];
  const waiting: ((s: unknown) => void)[] = [];
  let shut: (code: bigint) => void = () => undefined;
  const isClosed = new Promise<bigint>((resolve) => {
    shut = resolve;
  });
  let accepts = 0;
  const connection = {
    acceptBi: () => {
      accepts += 1;
      const next = streams.shift();
      return next
        ? Promise.resolve(next)
        : Promise.race([
            new Promise((resolve) => waiting.push(resolve)),
            isClosed.then(() => Promise.reject(new Error("closed"))),
          ]);
    },
    close: (code: bigint) => shut(code),
    closed: () => isClosed.then(() => "closed"),
    remoteId: () => ({ toString: () => macId }),
  };
  return {
    accepts: () => accepts,
    connection,
    isClosed,
    offer(stream: unknown) {
      const take = waiting.shift();
      if (take) {
        take(stream);
      } else {
        streams.push(stream);
      }
    },
  };
}

/** The relay's sign-up side on a fake endpoint: `arrive` hands it a connection, `refused` counts the ones it turned away. */
function signupsOn(
  answer: (raw: unknown) => Promise<unknown>,
  slots = slotsOf(4, 500),
  lifetimeMs = 60_000
) {
  const arrivals: ((incoming: unknown) => void)[] = [];
  const queue: unknown[] = [];
  let refused = 0;
  const endpoint = {
    acceptNext: () =>
      queue.length > 0
        ? Promise.resolve(queue.shift())
        : new Promise((resolve) => arrivals.push(resolve)),
  };
  serveSignups(
    endpoint as never,
    { answer: answer as never },
    { lifetimeMs },
    slots
  );
  return {
    arrive(connection: ReturnType<typeof fakeConnection>) {
      const incoming = {
        accept: () =>
          Promise.resolve({ connect: async () => connection.connection }),
        refuse: () => {
          refused += 1;
          return Promise.resolve();
        },
      };
      const take = arrivals.shift();
      if (take) {
        take(incoming);
      } else {
        queue.push(incoming);
      }
    },
    refused: () => refused,
  };
}

/** One request on a stream; its answer lands in `written`. */
function requestStream(body: string) {
  const written: string[] = [];
  const limits: number[] = [];
  return {
    limits,
    stream: {
      recv: {
        readToEnd: (limit: number) => {
          limits.push(limit);
          return Buffer.byteLength(body) > limit
            ? Promise.reject(new Error("too long"))
            : Promise.resolve([...Buffer.from(body)]);
        },
      },
      send: {
        finish: async () => undefined,
        reset: async () => undefined,
        writeAll: (bytes: number[]) => {
          written.push(Buffer.from(bytes).toString());
          return Promise.resolve();
        },
      },
    },
    written,
  };
}

test("relay-signup-not-json: a request that isn't JSON, or one the desk fails on, is answered refused", async () => {
  const { arrive } = signupsOn(() => Promise.reject(new Error("boom")));
  const mac1 = fakeConnection(mac);
  arrive(mac1);
  const garbage = requestStream("not json");
  const failing = requestStream('{"op":"challenge"}');
  mac1.offer(garbage.stream);
  mac1.offer(failing.stream);
  await until(() => garbage.written.length + failing.written.length === 2);
  expect([garbage.written, failing.written]).toEqual([
    ['{"error":"refused"}'],
    ['{"error":"refused"}'],
  ]);
});

test("relay-signup-request-16kb: a request is read up to 16 KB; a longer one is refused", async () => {
  const { arrive } = signupsOn(async () => ({ challenge: "c" }));
  const mac1 = fakeConnection(mac);
  arrive(mac1);
  const long = requestStream(`"${"x".repeat(17_000)}"`);
  mac1.offer(long.stream);
  await until(() => long.written.length === 1);
  expect(long.limits).toEqual([16 * 1024]);
  expect(long.written).toEqual(['{"error":"refused"}']);
});

test("relay-signup-per-mac-4: a Mac key past its connections is closed with 429", async () => {
  const { arrive } = signupsOn(async () => ({}), slotsOf(1, 10));
  const first = fakeConnection(mac);
  const second = fakeConnection(mac);
  arrive(first);
  arrive(second);
  expect(await second.isClosed).toBe(429n);
});

test("relay-signup-total-evicts-idlest: with every slot held by idle Macs, a new Mac still gets its answer", async () => {
  const { arrive, refused } = signupsOn(
    async () => ({ challenge: "c" }),
    slotsOf(4, 2)
  );
  const [squatter, second] = [
    fakeConnection("1".repeat(64)),
    fakeConnection("2".repeat(64)),
  ];
  const squatters = [squatter, second];
  for (const s of squatters) {
    arrive(s);
  }
  await until(() => squatters.every((s) => s.accepts() > 0));
  const honest = fakeConnection(mac);
  arrive(honest);
  const ask = requestStream('{"op":"challenge"}');
  honest.offer(ask.stream);
  await until(() => ask.written.length === 1);
  expect(ask.written).toEqual(['{"challenge":"c"}']);
  expect(await squatter.isClosed).toBe(0n);
  expect(refused()).toBe(0);
});

test("relay-signup-idle-streams-closable: a Mac holding streams it never sends on is still closed for a new Mac", async () => {
  const { arrive, refused } = signupsOn(
    async () => ({ challenge: "c" }),
    slotsOf(4, 1)
  );
  const squatter = fakeConnection("1".repeat(64));
  arrive(squatter);
  squatter.offer({ recv: { readToEnd: never }, send: {} });
  await until(() => squatter.accepts() > 1);
  const honest = fakeConnection(mac);
  arrive(honest);
  const ask = requestStream('{"op":"challenge"}');
  honest.offer(ask.stream);
  await until(() => ask.written.length === 1);
  expect(await squatter.isClosed).toBe(0n);
  expect(refused()).toBe(0);
});

test("relay-signup-lifetime: a sign-up connection is closed once its time is up", async () => {
  const { arrive } = signupsOn(async () => ({}), slotsOf(4, 10), 20);
  const idle = fakeConnection(mac);
  arrive(idle);
  expect(await idle.isClosed).toBe(0n);
});

test("relay-signup-streams-capped: a connection's fifth stream waits until one of its four in flight ends", async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { arrive } = signupsOn(async () => {
    await held;
    return { challenge: "c" };
  });
  const busy = fakeConnection(mac);
  arrive(busy);
  const asks = Array.from({ length: 5 }, () =>
    requestStream('{"op":"challenge"}')
  );
  for (const ask of asks) {
    busy.offer(ask.stream);
  }
  await until(() => busy.accepts() === 4);
  for (let i = 0; i < 50; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a few loop turns for a fifth accept that must not come
    await turn();
  }
  expect(busy.accepts()).toBe(4);
  release();
  await until(() => asks.every((ask) => ask.written.length === 1));
});

test("relay-fly-config-matches-code: 443 carries Fly's PROXY line, 80 stays raw, the kill switch sits behind Fly's TLS, and Fly lets the relay see past its total", async () => {
  const configProblemsOf = (toml: string) => {
    const config = Bun.TOML.parse(toml) as {
      services: {
        concurrency?: { hard_limit: number; type: string };
        internal_port: number;
        ports: { handlers?: string[]; port: number }[];
      }[];
    };
    const tls = config.services.find((s) => s.internal_port === 443);
    const web = config.services.find((s) => s.internal_port === 80);
    const admin = config.services.find((s) => s.internal_port === ADMIN_PORT);
    return [
      ...(admin?.ports.every((p) => p.handlers?.join() === "tls,http")
        ? []
        : ["the kill switch needs Fly's TLS"]),
      ...(tls?.ports.every((p) => p.handlers?.join() === "proxy_proto")
        ? []
        : ["443 needs the proxy_proto handler"]),
      ...(web?.ports.every((p) => !p.handlers?.length)
        ? []
        : ["80 must stay raw TCP"]),
      ...(tls?.concurrency?.type === "connections" &&
      tls.concurrency.hard_limit > MAX_TLS
        ? []
        : ["443's hard limit must sit above MAX_TLS"]),
    ];
  };
  const text = await Bun.file(`${import.meta.dir}/fly.toml`).text();
  expect(configProblemsOf(text)).toEqual([]);
  expect(
    configProblemsOf(text.replace('handlers = ["proxy_proto"]', ""))
  ).toEqual(["443 needs the proxy_proto handler"]);
});

test("relay-wire-examples-parse: every JSON example in WIRE.md parses under wire.ts", async () => {
  const text = await Bun.file(`${import.meta.dir}/WIRE.md`).text();
  const examples = [...text.matchAll(/`(\{[^`]*\})`/g)].flatMap(([, span]) => {
    try {
      return [JSON.parse(span ?? "") as object];
    } catch {
      return [];
    }
  });
  expect(examples.length).toBeGreaterThan(5);
  const misfits = examples.filter((e) =>
    "op" in e
      ? !MacRequest.safeParse(e).success
      : !RelayAnswer.safeParse(e).success
  );
  expect(misfits).toEqual([]);
  expect(RelayAnswer.safeParse({ error: "x", extra: 1 }).success).toBe(false);
});

test("relay-tls-one-source-cannot-evict-others: at the total, the address holding the most loses its own idlest, never an honest visitor", async () => {
  const { dialed, dialer } = piped();
  const server = serveTls(
    storeWith("sam", "kim"),
    dialer,
    {},
    visitorSlotsOf(5, 5, 3)
  );
  const visit = await listening(server);
  // The honest visitor came first, so it is the idlest of all.
  const honest = await routed(visit, "sam", "198.51.100.20");
  await until(() => dialed.length === 1);
  const abuser = [
    await routed(visit, "sam", "203.0.113.66"),
    await routed(visit, "kim", "203.0.113.66"),
  ];
  await until(() => dialed.length === 3);
  const next = await routed(visit, "kim", "203.0.113.66");
  await closed(abuser[0] as Socket);
  await until(() => dialed.length === 4);
  expect(honest.destroyed).toBe(false);
  for (const s of [honest, abuser[1], next]) {
    s?.destroy();
  }
  server.close();
});
