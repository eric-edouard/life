import { expect, test } from "bun:test";
import { once } from "node:events";
import { type AddressInfo, connect as tcp } from "node:net";
import { connect } from "node:tls";
import { ACME_ALPN, acmeHandler, serveTls, WEB_ALPN } from "./relay";
import { openStore } from "./store";
import { helloFor } from "./test-support/hello";

const mac = "a".repeat(64);

/** A socket's close, its error included (`once` would reject on the error). */
const closed = (socket: { once: (e: "close", f: () => void) => unknown }) =>
  new Promise<void>((resolve) => socket.once("close", resolve));

/** A Mac's stream as the relay sees it: what the relay sends is kept; the Mac answers `reply` once it has read `until`. */
function fakeStream(reply: string, until = 1) {
  const sent: Buffer[] = [];
  let answered = false;
  let ready: () => void = () => undefined;
  const enough = new Promise<void>((resolve) => {
    ready = resolve;
  });
  return {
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
        readToEnd: async () => [...Buffer.from(reply)],
        stop: async () => undefined,
      },
      send: {
        finish: async () => undefined,
        reset: async () => undefined,
        writeAll: (bytes: number[]) => {
          sent.push(Buffer.from(bytes));
          if (Buffer.concat(sent).length >= until) {
            ready();
          }
          return Promise.resolve();
        },
      },
    },
  };
}

function storeWith(name: string) {
  const store = openStore(":memory:");
  store.add(name, mac, "https://acme-v02.api.letsencrypt.org/acme/acct/1");
  return store;
}

test("443: a known name's TLS bytes go to its Mac unopened, ClientHello first, and the Mac's bytes come back", async () => {
  const hello = await helloFor("sam.hostedbyme.app");
  const fake = fakeStream("server bytes", hello.length + 5);
  const dialed: string[] = [];
  const server = serveTls(storeWith("sam"), {
    stream: (macId, alpn) => {
      dialed.push(`${macId} ${Buffer.from(alpn)}`);
      return Promise.resolve(fake.stream as never);
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const visitor = tcp({
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
  });
  visitor.write(hello);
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

test("443: an unknown name is closed with nothing dialed", async () => {
  let dialed = false;
  const server = serveTls(storeWith("sam"), {
    stream: () => {
      dialed = true;
      return Promise.reject(new Error("no"));
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = connect({
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    servername: "nobody.hostedbyme.app",
  });
  client.on("error", () => undefined);
  await closed(client);
  server.close();
  expect(dialed).toBe(false);
});

test("80: an HTTP-01 challenge for a known name is asked of its Mac; anything else redirects to HTTPS", async () => {
  const fake = fakeStream("token.thumbprint");
  const asked: string[] = [];
  const handle = acmeHandler(storeWith("sam"), {
    stream: (_macId, alpn) => {
      asked.push(Buffer.from(alpn).toString());
      return Promise.resolve(fake.stream as never);
    },
  });
  const token = "abcdefghijklmnop_-1234";
  const answer = await handle(
    new Request(`http://sam.hostedbyme.app/.well-known/acme-challenge/${token}`)
  );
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
  const unknown = await handle(
    new Request(
      `http://nobody.hostedbyme.app/.well-known/acme-challenge/${token}`
    )
  );
  expect(unknown.status).toBe(404);
});
