import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOf } from "../../core/jsonl";
import { untilAnswers } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import {
  BRIDGES,
  OWNER,
  readYaml,
} from "../../sources/matrix/matrix-homeserver";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { pendingKeysOf } from "./app-keys";
import {
  bridgeConfigOf,
  changeBridgeSource,
  doublePuppetTokenOf,
  parseAppKeyValues,
  RUN_BRIDGES,
  syncBundledBridge,
  withKeys,
  writeBridgeConfig,
} from "./bridges";
import type { PortalJoins } from "./portal-joins";
import { readPortalJoins } from "./portal-joins";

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

const modeOf = (path: string) => statSync(path).mode.toString(8).slice(-3);
const HEX_TOKEN = /^[0-9a-f]{64}$/;

const GENERATED = {
  backfill: { enabled: false, max_initial_messages: 50, threads: {} },
  bridge: {
    mute_only_on_create: true,
    permissions: {},
    tag_only_on_create: true,
  },
  double_puppet: { secrets: { "example.com": "as_token:foobar" } },
};
const OPEN: PortalJoins = {
  doublePuppet: ["linkedin"],
  failedWhy: null,
  passedAt: "2026-12-09T10:00:00.000Z",
  proofRooms: ["!proof"],
};
const CAUGHT_UP = {
  enabled: true,
  max_catchup_messages: 500,
  max_initial_messages: 50,
  threads: {},
};

test("catch-up on in a bridge's config: what came in while it was out is bridged, the rest kept", () => {
  expect(
    bridgeConfigOf(GENERATED, {
      asToken: null,
      gate: OPEN,
      network: "linkedin",
    })
  ).toEqual({ ...GENERATED, backfill: CAUGHT_UP });
});

test("double-puppet-gate-closes: double puppeting is on only for a listed network while the gate is open, and off again when it closes", () => {
  const on = bridgeConfigOf(GENERATED, {
    asToken: "t0k",
    gate: OPEN,
    network: "linkedin",
  });
  expect(on).toEqual({
    backfill: CAUGHT_UP,
    bridge: {
      mute_only_on_create: false,
      permissions: {},
      tag_only_on_create: false,
    },
    double_puppet: {
      secrets: {
        "example.com": "as_token:foobar",
        "life.local": "as_token:t0k",
      },
    },
  });
  expect(
    bridgeConfigOf(on, { asToken: "t0k", gate: OPEN, network: "linkedin" })
  ).toEqual(on);
  // A failed proof, LinkedIn no longer listed, portal-joins.json deleted: the config returns to its pre-pass keys exactly.
  const neverPassed = { ...GENERATED, backfill: CAUGHT_UP };
  const closed = [
    { ...OPEN, failedWhy: "lost a session", passedAt: null },
    { ...OPEN, doublePuppet: [] },
    readPortalJoins(join(mkdtempSync(join(tmpdir(), "joins-")), "gone.json")),
  ];
  for (const gate of closed) {
    expect(
      bridgeConfigOf(on, { asToken: "t0k", gate, network: "linkedin" })
    ).toEqual(neverPassed);
  }
  expect(
    bridgeConfigOf(GENERATED, { asToken: "t0k", gate: OPEN, network: "line" })
  ).toEqual({ ...GENERATED, backfill: CAUGHT_UP });
});

test("the double-puppet registration is a secret, made once, listed while the gate is open, unlisted when no network is", () => {
  expect(SECRETS.doublePuppet).toBe(
    join(BRIDGES, "doublepuppet", "registration.yaml")
  );
  const homeserver = join(BRIDGES, "synapse", "homeserver.yaml");
  mkdirSync(join(homeserver, ".."), { recursive: true });
  writeFileSync(homeserver, "app_service_config_files: [line.yaml]\n");
  const listed = () =>
    readYaml(homeserver).app_service_config_files as string[];

  const token = doublePuppetTokenOf(OPEN);
  expect(token).toMatch(HEX_TOKEN);
  expect(modeOf(SECRETS.doublePuppet)).toBe("600");
  expect(modeOf(homeserver)).toBe("600");
  expect(readYaml(SECRETS.doublePuppet)).toMatchObject({
    namespaces: { users: [{ exclusive: false }] },
    sender_localpart: "life-doublepuppet",
    url: null,
  });
  const { regex } = (
    readYaml(SECRETS.doublePuppet).namespaces as {
      users: { regex: string }[];
    }
  ).users[0] as { regex: string };
  expect(new RegExp(regex).test(OWNER)).toBe(true);
  expect(new RegExp(regex).test("@ownerx:life.local")).toBe(false);
  expect(listed()).toEqual(["line.yaml", SECRETS.doublePuppet]);
  expect(doublePuppetTokenOf(OPEN)).toBe(token);

  expect(doublePuppetTokenOf({ ...OPEN, doublePuppet: [] })).toBeNull();
  expect(listed()).toEqual(["line.yaml"]);
});

test("a bridge's config is written 0600, its last state kept once a day beside it, 0600 too", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-config-"));
  const path = join(dir, "config.yaml");
  writeFileSync(path, "bridge: {}\n", { mode: 0o644 });
  writeBridgeConfig(path, { bridge: { a: 1 } });
  writeBridgeConfig(path, { bridge: { a: 2 } });
  const dated = readdirSync(dir).filter((f) => f.startsWith("config.yaml."));
  expect(dated).toHaveLength(1);
  expect(readFileSync(join(dir, dated[0] as string), "utf8")).toBe(
    "bridge: {}\n"
  );
  for (const f of ["config.yaml", dated[0] as string]) {
    expect(modeOf(join(dir, f))).toBe("600");
  }
  expect(readYaml(path)).toEqual({ bridge: { a: 2 } });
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

test("settings-setup-cli-owner-gates: bridge add/remove records each source change once", () => {
  const before = readSettings();
  const network = NETWORKS.find((n: Network) => !n.readByItsApp);
  if (!network) {
    throw new Error("No bridged network");
  }
  try {
    setSettings({ sources: before.sources.filter((s) => s !== network.name) });
    expect(changeBridgeSource(network, true)).toBe(true);
    expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
      allowedBy: `bridge add ${network.name}`,
      ref: "sources",
    });
    expect(changeBridgeSource(network, true)).toBe(false);
    expect(changeBridgeSource(network, false)).toBe(true);
    expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
      allowedBy: `bridge remove ${network.name}`,
      ref: "sources",
    });
  } finally {
    writeSettings(SETTINGS, before);
  }
});
