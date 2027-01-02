import { describe, expect, it, test } from "bun:test";

import type { DialEndpoint, DialIroh, RelayBiStream } from "./relay";
import { macDialer, WEB_ALPN } from "./relay";

/** A Mac's iroh id: 32 bytes as hex. */
const ID_CHARS = 64;
const mac = "a".repeat(ID_CHARS);
const other = "b".repeat(ID_CHARS);
const never = <T>(): Promise<T> =>
  new Promise<T>(() => {
    // Never settles.
  });
/** Every promise already settled has run its callbacks. */
const settle = (): Promise<unknown> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

class StubEndpointAddr {
  readonly id: string;
  readonly relayUrl?: string | null | undefined;

  constructor(id: string, relayUrl?: string | null) {
    this.id = id;
    this.relayUrl = relayUrl;
  }
}

/** Iroh's address types as the dialer uses them: a Mac's id is its own address. */
const irohStub: DialIroh<string, StubEndpointAddr> = {
  EndpointAddr: StubEndpointAddr,
  EndpointId: { fromString: (id: string) => id },
};

const emptyStream: RelayBiStream = {
  recv: {
    read: () => Promise.resolve([]),
    readToEnd: () => Promise.resolve([]),
    stop: () => Promise.resolve(),
  },
  send: {
    finish: () => Promise.resolve(),
    reset: () => Promise.resolve(),
    writeAll: () => Promise.resolve(),
  },
};

test("relay-dialer-total-cap: past its ceiling a new Mac is refused before any connection is made", async () => {
  let connects = 0;
  const dialer = macDialer(
    {
      connect: () => {
        connects += 1;
        return never();
      },
    },
    irohStub,
    1
  );
  dialer.stream(mac, WEB_ALPN).catch(() => undefined);
  await expect(dialer.stream(other, WEB_ALPN)).rejects.toThrow(
    "too many Macs dialed"
  );
  expect(connects).toBe(1);
});

/** An endpoint whose first connection fails to open a stream and closes on `failedClosed`; it records what is closed. */
const retryingEndpoint = (
  closes: string[],
  failedClosed: Promise<void>
): DialEndpoint<StubEndpointAddr> => {
  let connects = 0;
  return {
    connect: () => {
      connects += 1;
      const n = connects;
      return Promise.resolve({
        close: () => {
          closes.push(`c${n}`);
        },
        closed: () => (n === 1 ? failedClosed : never()),
        openBi: () =>
          n === 1
            ? Promise.reject(new Error("gone"))
            : Promise.resolve(emptyStream),
      });
    },
  };
};

describe("relay-dialer-retry-tracked", () => {
  it("a retried dial stays counted and closable after the failed one settles", async () => {
    const closes: string[] = [];
    // The failed connection settles only once the retry replaced it.
    const failedClosed = Promise.withResolvers<void>();
    const dialer = macDialer(
      retryingEndpoint(closes, failedClosed.promise),
      irohStub,
      1
    );
    await dialer.stream(mac, WEB_ALPN);
    failedClosed.resolve();
    await settle();
    await expect(dialer.stream(other, WEB_ALPN)).rejects.toThrow(
      "too many Macs dialed"
    );
    dialer.close(mac);
    await settle();
    expect(closes).toStrictEqual(["c2"]);
  });

  it("two visitors on one failed connection share one retry, never evicting it", async () => {
    const closes: string[] = [];
    const dialer = macDialer(retryingEndpoint(closes, never()), irohStub);
    await Promise.all([
      dialer.stream(mac, WEB_ALPN),
      dialer.stream(mac, WEB_ALPN),
    ]);
    dialer.close(mac);
    await settle();
    expect(closes).toStrictEqual(["c2"]);
  });
});
