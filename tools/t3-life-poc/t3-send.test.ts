import { expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clientOf,
  type Io,
  originOf,
  readClient,
  sendToThread,
} from "./t3-send";

// The trial's one send into T3 threads: its kept MCP token, renewed and signed in again as needed. Made-up tokens.

const DAY = 24 * 3_600_000;
const sent = { sent: { delivery: "steered" as const, runId: "run-1" } };

const harness = (
  kept?: string,
  first: Awaited<ReturnType<Io["callSend"]>> = sent
) => {
  const dir = mkdtempSync(join(tmpdir(), "t3-send-"));
  if (kept !== undefined) {
    writeFileSync(join(dir, "t3-mcp.json"), kept);
  }
  const tokens: string[] = [];
  let signIns = 0;
  const io: Io = {
    callSend: (token: string) => {
      tokens.push(token);
      return Promise.resolve(tokens.length === 1 ? first : sent);
    },
    signIn: () => {
      signIns += 1;
      return Promise.resolve({
        expires: Date.now() + 30 * DAY,
        token: `new-${signIns}`,
      });
    },
  };
  const send = () =>
    sendToThread({ dir, t3: "t3", t3Home: dir }, "thread-1", "hi", io);
  return { dir, send, signIns: () => signIns, tokens };
};

test("a kept token is used as is; none, torn or about to end is signed in again, kept 0600", async () => {
  const ok = harness(
    JSON.stringify({ expires: Date.now() + 10 * DAY, token: "kept" })
  );
  expect(await ok.send()).toEqual({ delivery: "steered", run: "run-1" });
  expect([ok.tokens, ok.signIns()]).toEqual([["kept"], 0]);
  const hs = [
    undefined,
    "{tor",
    JSON.stringify({ expires: Date.now() + 3_600_000, token: "old" }),
  ].map((kept) => harness(kept));
  await Promise.all(hs.map((h) => h.send()));
  for (const h of hs) {
    expect([h.tokens, h.signIns()]).toEqual([["new-1"], 1]);
    expect(readClient(join(h.dir, "t3-mcp.json"))?.token).toBe("new-1");
    expect(statSync(join(h.dir, "t3-mcp.json")).mode.toString(8)).toEndWith(
      "600"
    );
  }
});

test("a refused token (HTTP 401) is signed in again once; any other failure throws", async () => {
  const kept = JSON.stringify({
    expires: Date.now() + 10 * DAY,
    token: "revoked",
  });
  const h = harness(kept, {
    failure: "T3 Code MCP endpoint responded with HTTP 401.",
  });
  await h.send();
  expect([h.tokens, h.signIns()]).toEqual([["revoked", "new-1"], 1]);
  const refused = harness(kept, { failure: "runtime_mode_escalation_denied" });
  await expect(refused.send()).rejects.toThrow(
    "runtime_mode_escalation_denied"
  );
});

test("T3's token answer must hold a token and its lifetime; its origin must be this Mac", () => {
  expect(clientOf({ access_token: "a", expires_in: 60 }, 1000)).toEqual({
    expires: 61_000,
    token: "a",
  });
  expect(() => clientOf({ expires_in: 60 }, 0)).toThrow("no MCP token");
  expect(() => clientOf({ access_token: "a" }, 0)).toThrow("no MCP token");
  const home = mkdtempSync(join(tmpdir(), "t3-home-"));
  const runtime = (origin: string) =>
    writeFileSync(
      join(home, "userdata/server-runtime.json"),
      JSON.stringify({ origin })
    );
  Bun.spawnSync(["mkdir", "-p", join(home, "userdata")]);
  runtime("http://127.0.0.1:3773");
  expect(originOf(home)).toBe("http://127.0.0.1:3773");
  runtime("http://100.64.0.1:3773");
  expect(() => originOf(home)).toThrow("not on this Mac");
});
