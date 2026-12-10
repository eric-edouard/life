import { expect, test } from "bun:test";
import { BoundedCache, cached, forgetCached } from "./cached";

test("resident nested values, overwrite/delete and async completions stay within byte and entry bounds", async () => {
  const disposed: unknown[] = [];
  const cache = new BoundedCache<string, unknown>(
    3,
    (value) => disposed.push(value),
    1000
  );
  const a = { nested: ["a".repeat(300)] };
  const b = { nested: new Map([["key", "b".repeat(300)]]) };
  cache.set("a", a);
  cache.set("b", b);
  cache.get("a");
  cache.set("c", { nested: ["c".repeat(300)] });
  expect(cache.get("b")).toBeUndefined();
  expect(disposed).toEqual([b]);
  expect(cache.weight).toBeLessThanOrEqual(1000);
  cache.set("a", "replacement");
  expect(disposed).toEqual([b, a]);
  cache.set("a", "replacement");
  expect(cache.delete("a")).toBe(true);
  expect(cache.delete("a")).toBe(false);
  cache.delete("c");
  expect(cache.weight).toBe(0);
  cache.set("honest", "kept");
  cache.set("huge", { nested: ["x".repeat(5000)] });
  expect(cache.get("honest")).toBe("kept");
  cache.delete("honest");
  expect(cache.size).toBe(0);
  cache.set("unweighable", { read: () => "text" });
  expect(cache.size).toBe(0);
  const promise = Promise.resolve({ nested: ["x".repeat(5000)] });
  const pending = new BoundedCache<string, unknown>(3, undefined, 1000);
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

test("opaque projections and nested promises keep cache identity without strongly retaining their hidden data", () => {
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
