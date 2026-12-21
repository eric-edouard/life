import { describe, expect, test as it } from "bun:test";

import { crashesToRepair, keyOf, SPIKE_PER_HOUR } from "./crash-watch";
import type { DiagnosticGroup } from "./crash-watch";

// Synthetic diagnostics only: made-up signatures, builds and ids.
const BUILD = "20300101.1200";
const group = (
  signature: string,
  builds: string[],
  count = 1,
  kinds = [signature.split(" ")[0] ?? "crash"]
): DiagnosticGroup => ({
  builds: builds.map((b) => (b.startsWith("server") ? b : `1.0 (${b})`)),
  count,
  ids: Array.from({ length: count }, (_, i) => `ID-${signature.length}-${i}`),
  kinds,
  signature,
});
const SYSTEM_CRASH =
  "crash | signal 5 | libdispatch.dylib+0x37da0 | libswift_Concurrency.dylib+0x287ac";

describe("crashesToRepair", () => {
  it("a crash seen only on the delivered build is new, even once", () => {
    const hit = group(SYSTEM_CRASH, [BUILD]);
    expect(crashesToRepair(BUILD, [hit], [hit])).toEqual([
      {
        build: BUILD,
        count: 1,
        ids: hit.ids,
        key: SYSTEM_CRASH,
        reason: "new",
        signature: SYSTEM_CRASH,
      },
    ]);
  });

  it("a known crash from earlier builds triggers only as a spike", () => {
    const history = [group(SYSTEM_CRASH, [BUILD, "20291231.0900"], 40)];
    const below = [group(SYSTEM_CRASH, [BUILD], SPIKE_PER_HOUR - 1)];
    const spike = [group(SYSTEM_CRASH, [BUILD], SPIKE_PER_HOUR)];
    expect(crashesToRepair(BUILD, history, below)).toEqual([]);
    expect(crashesToRepair(BUILD, history, spike).map((c) => c.reason)).toEqual(
      ["spike"]
    );
  });

  it("the app's own offsets move per build: the same crash on a new build is not new", () => {
    const old = group("hang | Life+0x1000 | UIKitCore+0x20", ["20291231.0900"]);
    const now = group("hang | Life+0x2000 | UIKitCore+0x20", [BUILD]);
    expect(keyOf(now.signature)).toBe(keyOf(old.signature));
    expect(keyOf("hang | ?+0x2000 | UIKitCore+0x20")).toBe(
      keyOf("hang | ?+0x1000 | UIKitCore+0x20")
    );
    expect(crashesToRepair(BUILD, [old, now], [now])).toEqual([]);
  });

  it("ignores other builds, errors, exceptions and the server", () => {
    const hour = [
      group(SYSTEM_CRASH, ["20291231.0900"], 9),
      group("app_error | Life/Sync.swift:1 | ClientError", [BUILD], 9, [
        "app_error",
      ]),
      group("disk_write_exception | Life+0x10", [BUILD], 9, [
        "disk_write_exception",
      ]),
      group("server_error | search | Error | 500", ["server (abc1234)"], 9, [
        "server_error",
      ]),
    ];
    expect(crashesToRepair(BUILD, hour, hour)).toEqual([]);
  });
});
