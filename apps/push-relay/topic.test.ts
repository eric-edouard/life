import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The relay takes its APNs topic, the app's bundle id, from its env (`APNS_TOPIC` in fly.toml), so it imports nothing
// of the app. This is the one file here that reads the app's project.yml, as text, to keep the two equal.

const APP_BUNDLE_ID = /^\s*PHONE_BUNDLE_ID:\s*(\S+)\s*$/m;
const RELAY_TOPIC = /^\s*APNS_TOPIC\s*=\s*"([^"]+)"/m;
const read = (path: string) =>
  readFileSync(join(import.meta.dir, path), "utf8");

test("fly.toml's APNS_TOPIC is the app's bundle id, PHONE_BUNDLE_ID in project.yml", () => {
  const app = APP_BUNDLE_ID.exec(read("../voice/apps/ios/project.yml"))?.[1];
  const relay = RELAY_TOPIC.exec(read("fly.toml"))?.[1];
  expect(app).toBeDefined();
  expect(relay).toBe(app);
});
