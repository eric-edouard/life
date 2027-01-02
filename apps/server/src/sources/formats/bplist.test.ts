import { expect, test } from "bun:test";

import { readBplist } from "./bplist";

// Made-up lists written by `plutil -convert binary1`.
test("a binary property list reads its numbers, strings, data, arrays and dictionaries", () => {
  const list = Buffer.from(
    "YnBsaXN0MDDXAQIDBAUGBwgJCgsMDxBRdFFkUXJRblRsaXN0UWZRcwlDAQIDIz/4AAAAAAAAEQEsog0OEAFReAhlAGgA6QBsAGwAbwgXGRsdHyQmKCktNjk8PkBBAAAAAAAAAQEAAAAAAAAAEQAAAAAAAAAAAAAAAAAAAEw=",
    "base64"
  );
  expect(readBplist(list)).toEqual({
    d: new Uint8Array([1, 2, 3]),
    f: false,
    list: [1, "x"],
    n: 300,
    r: 1.5,
    s: "héllo",
    t: true,
  });
});

test("anything but a binary property list throws", () => {
  expect(() => readBplist(Buffer.from("<plist/>"))).toThrow(
    "not a binary property list"
  );
});

test("dictionary coerces numeric and boolean keys to strings and rejects non-primitive keys", () => {
  const trailer = new Uint8Array(32);
  trailer[6] = 1;
  trailer[7] = 1;
  const view = new DataView(trailer.buffer);
  view.setBigUint64(8, 5n);
  view.setBigUint64(16, 0n);
  view.setBigUint64(24, 20n);
  const primitiveDict = Uint8Array.from([
    ...Buffer.from("bplist00"),
    0xd2,
    1,
    2,
    3,
    4,
    0x10,
    1,
    0x09,
    0x51,
    0x61,
    0x51,
    0x62,
    8,
    13,
    15,
    16,
    18,
    ...trailer,
  ]);
  expect(readBplist(primitiveDict)).toEqual({ "1": "a", true: "b" });

  // Replace boolean key (0x09) with null (0x00): non-primitive key still throws.
  const nullKeyDict = Uint8Array.from(primitiveDict);
  nullKeyDict[15] = 0x00;
  expect(() => readBplist(nullKeyDict)).toThrow(TypeError);
});
