import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { publishLinkFailure, readLinkFailure } from "./whatsapp-link-health";

const at = 1_800_000_000_000;

test("publishes retrying down, stopped down and signed-out states without leaking extra fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-link-health-"));
  const file = join(dir, "health.json");
  try {
    publishLinkFailure("down", file, at);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      at,
      state: "down",
    });
    expect(readLinkFailure(file)).toEqual({
      at,
      state: "down",
      recovery: "Life retries automatically",
    });

    publishLinkFailure("down_stopped", file, at);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      at,
      state: "down_stopped",
    });
    const stopped = readLinkFailure(file);
    expect(stopped).toEqual({
      at,
      state: "down",
      recovery:
        "Windows tray > Set up Life > Review setup (if shown) > WhatsApp",
    });
    expect(stopped?.recovery.toLowerCase()).not.toContain("retr");

    publishLinkFailure("signed_out", file, at);
    expect(readLinkFailure(file)).toEqual({
      at,
      state: "signed_out",
      recovery:
        "Windows tray > Set up Life > Review setup (if shown) > WhatsApp > Link WhatsApp",
    });

    publishLinkFailure(undefined, file, at);
    expect(existsSync(file)).toBe(false);
    expect(readLinkFailure(file)).toBeUndefined();

    for (const bad of [
      JSON.stringify({ at, state: "down", qr: "secret" }),
      JSON.stringify({ at, state: "retrying" }),
      JSON.stringify({ at: 0, state: "down" }),
      JSON.stringify({ at: 1.5, state: "down" }),
      "{",
    ]) {
      writeFileSync(file, bad);
      expect(readLinkFailure(file)).toBeUndefined();
    }

    expect(() => publishLinkFailure("down", dir, at)).not.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
