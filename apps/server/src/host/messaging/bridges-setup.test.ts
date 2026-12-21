import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { rowsOf } from "../../core/jsonl";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { OWNER_CHANGES } from "../settings/owner-changes";
import {
  changeBridgeSource,
  parseAppKeyValues,
  syncBundledBridge,
} from "./bridges";

test("parseAppKeyValues allowlists pending paths, validates types, trims values, and never echoes unexpected keys", () => {
  const telegram = NETWORKS.find((n) => n.name === "telegram");
  if (!telegram) {
    throw new Error("No telegram network");
  }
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
  } catch (error) {
    unexpectedErr = error instanceof Error ? error.message : String(error);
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
  writeFileSync(built, "v1-binary");
  expect(syncBundledBridge(built, bin)).toBe(true);
  expect(readFileSync(bin, "utf-8")).toBe("v1-binary");
  expect(existsSync(`${bin}.new`)).toBe(false);

  expect(syncBundledBridge(built, bin)).toBe(false);

  writeFileSync(built, "v2-binary");
  expect(syncBundledBridge(built, bin)).toBe(true);
  expect(readFileSync(bin, "utf-8")).toBe("v2-binary");
  expect(existsSync(`${bin}.new`)).toBe(false);
});

test("settings-setup-cli-owner-gates: bridge add/remove records each source change once", () => {
  const before = readSettings();
  const network = NETWORKS.find((n: Network) => n.name === "whatsapp");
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
