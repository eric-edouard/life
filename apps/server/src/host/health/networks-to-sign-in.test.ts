import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { readSettings, setSettings } from "../../core/settings";
import { fixesNow } from "../../memory/owner-requests/fix-owner-requests";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import {
  forgetSignIn,
  readSignIns,
  recordSignIns,
  signInsOf,
  withPins,
} from "./networks-to-sign-in";

test("a failed bridge read is never a change: it keeps the network's last good sign-in, and a read sees it gone only from the bridge's own word", () => {
  const signedOut = {
    label: "LINE",
    name: "line",
    state: "signed-out" as const,
  };
  const read = (logins?: { state?: { state_event?: string } }[]) => [
    { label: "LINE", logins, name: "line" },
  ];
  expect(signInsOf([signedOut], read(undefined))).toEqual([signedOut]);
  expect(signInsOf([], read(undefined))).toEqual([]);
  expect(
    signInsOf([signedOut], read([{ state: { state_event: "CONNECTED" } }]))
  ).toEqual([]);
  expect(signInsOf([], read([]))).toEqual([
    { label: "LINE", name: "line", state: "never-linked" },
  ]);
  // Regression (#4994): a bridge just restarted has no state yet, then connects, before it says he is out again.
  for (const login of [{}, { state: { state_event: "CONNECTING" } }]) {
    expect(signInsOf([signedOut], read([login]))).toEqual([signedOut]);
    expect(signInsOf([], read([login]))).toEqual([]);
  }
});

test("a PIN the watcher got shows at once, before the bridges' read sees LINE signed out", () => {
  const started = join(BRIDGES, "sign-back-in.json");
  mkdirSync(BRIDGES, { recursive: true });
  writeFileSync(
    started,
    JSON.stringify({
      line: { pin: "111222", pinUntil: Date.now() + 60_000, retryAt: 0 },
    })
  );
  try {
    expect(withPins([])).toEqual([
      { label: "LINE", name: "line", pin: "111222", state: "signed-out" },
    ]);
  } finally {
    rmSync(started, { force: true });
  }
});

test.each([
  ["whatsapp", "WhatsApp"],
  ["telegram", "Telegram"],
] as const)(
  "turning off %s immediately hides an existing sign-in request",
  (name, label) => {
    const { sources } = readSettings();
    const stored = join(BRIDGES, "sign-ins.json");
    mkdirSync(BRIDGES, { recursive: true });
    writeFileSync(
      stored,
      JSON.stringify([{ label, name, state: "signed-out" }])
    );
    const shown = () =>
      fixesNow({ readSignIns }, "2026-12-04").some(
        (f) => f.ref === `fix:signed-out/${name}`
      );
    try {
      setSettings({ sources: [name] });
      expect(shown()).toBe(true);
      setSettings({ sources: sources.filter((s) => s !== name) });
      expect(shown()).toBe(false);
    } finally {
      setSettings({ sources });
      rmSync(stored, { force: true });
    }
  }
);

test("the last good sign-in survives a restart: a failed first read keeps the stored one, and every process reads only that", async () => {
  // Regression (case sign-in-lost-on-restart): the sign-ins lived in one process's memory, so a restart's failed first read hid a needed card.
  const config = join(BRIDGES, "line", "config.yaml");
  const kept = existsSync(config) ? readFileSync(config, "utf-8") : undefined;
  const stored = join(BRIDGES, "sign-ins.json");
  mkdirSync(join(BRIDGES, "line"), { recursive: true });
  // A bridge that doesn't answer: nothing listens on port 9.
  writeFileSync(
    config,
    "appservice:\n  port: 9\nprovisioning:\n  shared_secret: s3cret\n"
  );
  writeFileSync(
    stored,
    JSON.stringify([{ label: "LINE", name: "line", state: "signed-out" }])
  );
  const { sources } = readSettings();
  try {
    setSettings({ sources: [...new Set([...sources, "line" as const])] });
    await recordSignIns();
    expect(fixesNow({ readSignIns }, "2026-12-04").map((f) => f.ref)).toEqual([
      "fix:signed-out/line",
    ]);
    // He linked it: its card leaves at once, before the watcher's next read.
    forgetSignIn("line");
    expect(fixesNow({ readSignIns }, "2026-12-04")).toEqual([]);
  } finally {
    setSettings({ sources });
    rmSync(stored, { force: true });
    if (kept === undefined) {
      rmSync(config, { force: true });
    } else {
      writeFileSync(config, kept);
    }
  }
});
