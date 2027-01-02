import { expect, test } from "bun:test";

import { BoundedCache, cached, forgetCached } from "./cached";

test("resident nested values, overwrite/delete and async completions stay within byte and entry bounds", async () => {
  const disposed: unknown[] = [];
  const cache = new BoundedCache<string, unknown>(3, (value) => {
    disposed.push(value);
  });
  const part = Math.floor(cache.maxWeight * 0.4);
  const a = { nested: ["a".repeat(300)] };
  const b = { nested: new Map([["key", "b".repeat(300)]]) };
  cache.set("a", a, part);
  cache.set("b", b, part);
  cache.get("a");
  cache.set("c", { nested: ["c".repeat(300)] }, part);
  expect(cache.get("b")).toBeUndefined();
  expect(disposed).toEqual([b]);
  expect(cache.weight).toBeLessThanOrEqual(cache.maxWeight);
  cache.set("a", "replacement");
  expect(disposed).toEqual([b, a]);
  cache.set("a", "replacement");
  expect(cache.delete("a")).toBe(true);
  expect(cache.delete("a")).toBe(false);
  cache.delete("c");
  expect(cache.weight).toBe(0);
  cache.set("honest", "kept");
  cache.set("huge", { nested: ["x".repeat(5000)] }, cache.maxWeight + 1);
  expect(cache.get("honest")).toBe("kept");
  cache.delete("honest");
  expect(cache.size).toBe(0);
  const unweighable = { read: () => "text" };
  cache.set("unweighable", unweighable);
  expect(cache.get("unweighable")).toBe(unweighable);
  cache.delete("unweighable");
  const promise = Promise.resolve({ nested: ["x".repeat(5000)] });
  const pending = new BoundedCache<string, unknown>(3);
  pending.set("pending", promise);
  expect(pending.get("pending")).toBe(promise);
  await promise;
  expect(pending.weight).toBeLessThan(128);
  pending.delete("pending");
  expect(pending.weight).toBe(0);
  expect(() => new BoundedCache(0)).toThrow("positive");
});

test("an evicted pending result cannot replace a later entry; cached reads keep revision and explicit invalidation", async () => {
  let finish!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const cache = new BoundedCache<string, unknown>(1);
  cache.set("same", pending);
  cache.set("same", "new");
  finish("old");
  await pending;
  expect(cache.get("same")).toBe("new");
  let reads = 0;
  const read = () => {
    reads += 1;
    return reads;
  };
  expect(await cached("fixture-byte-limit", 10_000, read, "first")).toBe(1);
  expect(await cached("fixture-byte-limit", 10_000, read, "first")).toBe(1);
  expect(await cached("fixture-byte-limit", 10_000, read, "next")).toBe(2);
  forgetCached("fixture-byte-limit");
  expect(await cached("fixture-byte-limit", 10_000, read, "next")).toBe(3);
  forgetCached("fixture-byte-limit");
});

test("opaque projections and nested promises keep strong identity under the entry bound", () => {
  const cache = new BoundedCache<string, unknown>(4);
  const projection = {
    canon: (ref: string) => ref,
    list: Promise.resolve(["one"]),
  };
  cache.set("projection", projection);
  expect(cache.get("projection")).toBe(projection);
  expect(cache.weight).toBeLessThan(128);
  cache.delete("projection");
  expect(cache.size).toBe(0);
});

test("TTL memos, promise and closure caches retain their values across GC until eviction", async () => {
  const cache = new BoundedCache<
    string,
    Promise<string> | { read: () => string }
  >(2);
  cache.set("promise", Promise.resolve("retained"));
  cache.set("closure", { read: () => "retained" });
  let reads = 0;
  const read = () => {
    reads += 1;
    return reads;
  };
  for (let i = 0; i < 5; i += 1) {
    await cached("ttl-survives-gc", 60_000, read);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    Bun.gc(true);
  }
  expect(reads).toBe(1);
  expect(await cache.get("promise")).toBe("retained");
  const closure = cache.get("closure");
  expect(closure && "read" in closure ? closure.read() : undefined).toBe(
    "retained"
  );
  forgetCached("ttl-survives-gc");
});

test("cached re-weighs settled results against the 64 MiB byte budget", async () => {
  let firstReads = 0;
  const chunk = "a".repeat(25 * 1024 * 1024);
  const k1 = "reweigh-k1";
  const k2 = "reweigh-k2";
  const k3 = "reweigh-k3";
  try {
    await cached(k1, 60_000, () => {
      firstReads += 1;
      return chunk;
    });
    expect(firstReads).toBe(1);
    // Two more 25 MiB settled entries push total past 64 MiB, evicting k1.
    await cached(k2, 60_000, () => chunk);
    await cached(k3, 60_000, () => chunk);
    await cached(k1, 60_000, () => {
      firstReads += 1;
      return "small";
    });
    expect(firstReads).toBe(2);
  } finally {
    forgetCached(k1);
    forgetCached(k2);
    forgetCached(k3);
  }
});

test("cached evicts a rejected read so transient failures retry, without evicting a newer replacement entry", async () => {
  const transientKey = "cached-reject-evict";
  const racedKey = "cached-reject-race";
  try {
    let attempts = 0;
    await expect(
      cached(transientKey, 60_000, () => {
        attempts += 1;
        return Promise.reject(new Error("transient"));
      })
    ).rejects.toThrow("transient");
    expect(
      await cached(transientKey, 60_000, () => {
        attempts += 1;
        return "recovered";
      })
    ).toBe("recovered");
    expect(attempts).toBe(2);

    // An older in-flight rejection must not delete a newer entry written under a different revision.
    let rejectOld!: (err: Error) => void;
    const oldPending = new Promise<string>((_resolve, reject) => {
      rejectOld = reject;
    });
    const oldCall = cached(racedKey, 60_000, () => oldPending, "v1");
    let v2Reads = 0;
    const fresh = await cached(
      racedKey,
      60_000,
      () => {
        v2Reads += 1;
        return "fresh";
      },
      "v2"
    );
    expect(fresh).toBe("fresh");
    rejectOld(new Error("stale failure"));
    await expect(oldCall).rejects.toThrow("stale failure");
    // The newer "v2" entry stays cached and does not re-run read.
    expect(
      await cached(
        racedKey,
        60_000,
        () => {
          v2Reads += 1;
          return "should-not-run";
        },
        "v2"
      )
    ).toBe("fresh");
    expect(v2Reads).toBe(1);
  } finally {
    forgetCached(transientKey);
    forgetCached(racedKey);
  }
});
