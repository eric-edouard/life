import { expect, test } from "bun:test";

import { connected, transitionConnection } from "./mac-connection";

test("Mac proof moves monotonically and a refused or closed connection cannot advance", () => {
  const initial = connected();
  const ready = transitionConnection(initial, {
    engines: ["claude"],
    kind: "hello",
  });
  const heard = transitionConnection(ready, {
    at: new Date(100),
    kind: "proof",
  });
  expect(ready.phase).toBe("ready");
  expect(heard.heardAt.getTime()).toBe(100);
  expect(transitionConnection(heard, { at: new Date(50), kind: "proof" })).toBe(
    heard
  );
  for (const kind of ["refused", "closed"] as const) {
    const stopped = transitionConnection(heard, { kind });
    expect(stopped.phase).toBe(kind === "refused" ? "failed" : "disconnected");
    expect(
      transitionConnection(stopped, { at: new Date(200), kind: "proof" })
    ).toBe(stopped);
    expect(
      transitionConnection(stopped, { engines: ["claude"], kind: "hello" })
    ).toBe(stopped);
  }
  expect(initial.heardAt.getTime()).toBe(0);
});
