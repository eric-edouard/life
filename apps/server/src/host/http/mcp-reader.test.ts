import { expect, test } from "bun:test";

import { readerOf } from "./mcp-tool";

test("a call's reader: the agent identified by the grant or agent tool server, else the app by its client", () => {
  const auth = (clientId: string, extra?: Record<string, unknown>) => ({
    clientId,
    scopes: [],
    token: "",
    ...(extra ? { extra } : {}),
  });
  expect(
    readerOf(auth("registered-agent-tools", { agent: "agt_one" }))
  ).toEqual({
    id: "agt_one",
    kind: "agent",
  });
  expect(readerOf(auth("reads:agt_two", { readsFor: "agt_two" }))).toEqual({
    id: "agt_two",
    kind: "agent",
  });
  // A client id alone proves nothing.
  expect(readerOf(auth("reads:agt_three"))).toEqual({
    clientId: "reads:agt_three",
    kind: "app",
  });
  expect(readerOf(auth("client_app"))).toEqual({
    clientId: "client_app",
    kind: "app",
  });
  // No token at all is no one's: an app with no client.
  expect(readerOf()).toEqual({ clientId: "", kind: "app" });
});
