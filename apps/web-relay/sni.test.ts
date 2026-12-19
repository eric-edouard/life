import { expect, test } from "bun:test";

import { helloLengthOf, sniOf } from "./sni";
import { helloFor } from "./test-support/hello";

test("the name a real ClientHello asks for is read, lowercased", async () => {
  const hello = await helloFor("Sam-Notes.hostedbyme.app");
  expect(helloLengthOf(hello)).toBe(hello.length);
  expect(sniOf(hello)).toBe("sam-notes.hostedbyme.app");
});

test("a hello cut short, garbage, or one with no name reads as null", async () => {
  const hello = await helloFor("sam.hostedbyme.app");
  expect(sniOf(hello.subarray(0, 40))).toBeNull();
  expect(helloLengthOf(hello.subarray(0, 3))).toBeNull();
  expect(sniOf(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toBeNull();
  expect(sniOf(Buffer.alloc(300, 0xff))).toBeNull();
  const mangled = Buffer.from(hello);
  mangled.fill(0xff, 50);
  expect(() => sniOf(mangled)).not.toThrow();
  expect(sniOf(await helloFor())).toBeNull();
});
