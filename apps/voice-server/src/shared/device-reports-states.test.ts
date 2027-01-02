import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { connectionStates } from "./device-reports";

// The phone sends `ConnectionState.caseName` in every heartbeat; a name missing here rejects the whole heartbeat
// (`scan_timed_out` was, so a phone whose scan timed out went silent).
describe("heartbeat connection states", () => {
  test("every name the phone sends is accepted", () => {
    const swift = readFileSync(
      join(
        import.meta.dir,
        "../../../ios/Kit/Sources/CaptureTypes/ConnectionState.swift"
      ),
      "utf8"
    );
    const body = swift.slice(swift.indexOf("var caseName"));
    const sent = [...body.matchAll(/: "([a-z_]+)"/g)].flatMap((m) =>
      m[1] === undefined ? [] : [m[1]]
    );
    expect(sent.length).toBeGreaterThan(5);
    expect(
      sent.filter((s) => !(connectionStates as readonly string[]).includes(s))
    ).toEqual([]);
  });
});
