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

import {
  publishLinkFailure,
  readLinkFailure,
  readWhatsappLink,
} from "./whatsapp-link-health";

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

test("the link is what he chose, down only on a failure seen within a minute", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-link-"));
  const choice = join(dir, "live.json");
  const health = join(dir, "health.json");
  const linkAt = (now: number) => readWhatsappLink({ choice, health, now });
  try {
    expect(linkAt(at)).toBeUndefined();
    writeFileSync(choice, JSON.stringify("sync"));
    expect(linkAt(at)).toBe("linked");
    publishLinkFailure("down", health, at);
    expect(linkAt(at + 1000)).toBe("down");
    expect(linkAt(at + 60_000)).toBe("linked");
    writeFileSync(choice, JSON.stringify("lost"));
    expect(linkAt(at)).toBe("signed_out");
    for (const none of ["paused", "off"]) {
      writeFileSync(choice, JSON.stringify(none));
      expect(linkAt(at)).toBeUndefined();
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
