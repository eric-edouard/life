import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { untilAnswers } from "../core/proc";
import { NETWORKS, type Network } from "../sources/networks";
import { pendingKeysOf } from "./app-keys";
import {
  parseAppKeyValues,
  RUN_BRIDGES,
  syncBundledBridge,
  withCatchUp,
  withKeys,
} from "./bridges";

// A made-up program: says it started, and that it was stopped on TERM.
const program = (name: string) =>
  `#!/bin/sh\ntouch "$OUT/${name}.started"\ntrap 'touch "$OUT/${name}.stopped"; exit 0' TERM\nwhile :; do sleep 0.1; done\n`;

function put(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

test("the one job runs the homeserver and every added bridge, and stops each on TERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bridges-"));
  const out = join(dir, "out");
  mkdirSync(out);
  put(join(dir, "synapse", ".venv", "bin", "python"), program("synapse"));
  put(join(dir, "line", "bridge"), program("line"));
  put(join(dir, "line", "config.yaml"), "");
  put(join(dir, "gone", "bridge"), program("gone")); // no config: not added
  const job = Bun.spawn(["/bin/sh", "-c", RUN_BRIDGES], {
    cwd: dir,
    env: { ...process.env, OUT: out },
  });
  const has = (f: string) => existsSync(join(out, f));
  await untilAnswers(
    async () => (has("synapse.started") && has("line.started")) || undefined,
    "the made-up programs",
    5000
  );
  expect(has("gone.started")).toBe(false);
  job.kill("SIGTERM");
  await job.exited;
  expect(has("synapse.stopped") && has("line.stopped")).toBe(true);
});

test("a key still the example's is pending; one he set is not; writing keys keeps the rest of the config", () => {
  const example = { network: { api_hash: "x", api_id: 1, device: "d" } };
  const keys = ["network.api_id", "network.api_hash"];
  expect(pendingKeysOf(keys, example, example)).toEqual([
    { isNumber: true, path: "network.api_id" },
    { isNumber: false, path: "network.api_hash" },
  ]);
  const set = withKeys(example, {
    "network.api_hash": "abcdef0123",
    "network.api_id": 123_456,
  });
  expect(pendingKeysOf(keys, set, example)).toEqual([]);
  expect(set).toEqual({
    network: { api_hash: "abcdef0123", api_id: 123_456, device: "d" },
  });
  expect(example.network.api_id).toBe(1);
});

test("catch-up on in a bridge's config: what came in while it was out is bridged, the rest kept", () => {
  expect(
    withCatchUp({
      backfill: { enabled: false, max_initial_messages: 50, threads: {} },
      bridge: { permissions: {} },
    })
  ).toEqual({
    backfill: {
      enabled: true,
      max_catchup_messages: 500,
      max_initial_messages: 50,
      threads: {},
    },
    bridge: { permissions: {} },
  });
});

test("parseAppKeyValues allowlists pending paths, validates types, trims values, and never echoes unexpected keys", () => {
  const telegram = NETWORKS.find((n) => n.name === "telegram") as Network;
  const pending = [
    { isNumber: true, path: "network.api_id" },
    { isNumber: false, path: "network.api_hash" },
  ];

  // Unexpected YAML path is refused without echoing the key name.
  let unexpectedErr = "";
  try {
    parseAppKeyValues(telegram, pending, {
      "appservice.port": "9999",
      "network.api_hash": "hash123",
      "network.api_id": "42",
    });
  } catch (e) {
    unexpectedErr = (e as Error).message;
  }
  expect(unexpectedErr).toBe("Not done: unexpected key for Telegram.");
  expect(unexpectedErr).not.toContain("appservice.port");

  // Blank value rejected.
  expect(() =>
    parseAppKeyValues(telegram, pending, {
      "network.api_hash": "   ",
      "network.api_id": "42",
    })
  ).toThrow("Not done: enter api_hash.");

  // Non-numeric value rejected for numeric path.
  expect(() =>
    parseAppKeyValues(telegram, pending, {
      "network.api_hash": "hash123",
      "network.api_id": "not-a-number",
    })
  ).toThrow("Not done: api_id must be a number.");

  // Valid trimmed and coerced values succeed.
  expect(
    parseAppKeyValues(telegram, pending, {
      "network.api_hash": "  abcdef0123  ",
      "network.api_id": " 123456 ",
    })
  ).toEqual({
    "network.api_hash": "abcdef0123",
    "network.api_id": 123_456,
  });
});

test("syncBundledBridge copies when missing or changed, skips when identical, and leaves no .new file", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-sync-"));
  const built = join(dir, "bundled");
  const bin = join(dir, "bridge");
  put(built, "v1-binary");
  expect(syncBundledBridge(built, bin)).toBe(true);
  expect(readFileSync(bin, "utf8")).toBe("v1-binary");
  expect(existsSync(`${bin}.new`)).toBe(false);

  expect(syncBundledBridge(built, bin)).toBe(false);

  put(built, "v2-binary");
  expect(syncBundledBridge(built, bin)).toBe(true);
  expect(readFileSync(bin, "utf8")).toBe("v2-binary");
  expect(existsSync(`${bin}.new`)).toBe(false);
});
