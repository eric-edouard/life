import { afterEach, expect, spyOn, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import * as proc from "../../core/proc";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import * as unlockMac from "../platform/unlock-mac";
import type { Admitted } from "./auth";
import { unlockRoutes } from "./unlock-routes";

const was = readSettings();
afterEach(() => writeSettings(SETTINGS, was));

const KEY = `04${"ab".repeat(64)}`;

/** The routes behind a made-up admission: who the token says it is. */
const appAs = (extra: Record<string, unknown>) =>
  new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId: "x",
        extra,
        scopes: [],
        token: "t",
      } as AuthInfo);
      return next();
    })
    .route("/", unlockRoutes());

const post = (extra: Record<string, unknown>, path: string, body: unknown) =>
  appAs(extra).request(path, { body: JSON.stringify(body), method: "POST" });

test("unlock-routes-phone-only: an agent or another app never reaches the Mac", async () => {
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { unlockFromPhone: true },
  });
  for (const extra of [
    { agent: "coder" },
    {},
    { agent: "coder", phone: true },
  ]) {
    for (const path of ["/unlock/key", "/unlock/challenge", "/unlock/grant"]) {
      expect((await post(extra, path, {})).status).toBe(403);
    }
  }
});

test("unlock-routes-paused: with his switch on and the plug-in installed, his phone is told why and no helper runs", async () => {
  writeSettings(SETTINGS, {
    ...readSettings(),
    host: { unlockFromPhone: true },
  });
  const installed = spyOn(unlockMac, "readUnlock").mockResolvedValue({
    hasRule: true,
    isInstalled: true,
    isLocked: true,
    pendingCode: "4821-77",
    trustedCode: "4821-77",
  });
  const exec = spyOn(proc, "exec");
  try {
    for (const [path, body] of [
      ["/unlock/key", { publicKey: KEY }],
      ["/unlock/challenge", {}],
      ["/unlock/grant", { signature: `30${"ab".repeat(40)}` }],
    ] as const) {
      const refused = await post({ phone: true }, path, body);
      expect(refused.status).toBe(409);
      expect(await refused.text()).toBe(
        "Unlock is paused. Life is making it safer."
      );
    }
    // Nor by any other way in.
    await expect(unlockMac.unlockChallenge()).rejects.toThrow("paused");
    await expect(
      unlockMac.unlockWithGrant(`30${"ab".repeat(40)}`)
    ).rejects.toThrow("paused");
    expect(() => unlockMac.installUnlock()).toThrow("paused");
    expect(exec).not.toHaveBeenCalled();
  } finally {
    exec.mockRestore();
    installed.mockRestore();
  }
});

test("unlock-paused-remove: taking it off still asks macOS for its one prompt", async () => {
  const exec = spyOn(proc, "exec").mockResolvedValue({
    code: 0,
    killed: null,
    stderr: "",
    stdout: "",
    timedOut: false,
  });
  try {
    expect(await unlockMac.removeUnlock()).toEqual({
      done: true,
      isDeclined: false,
    });
    expect(exec.mock.calls.map(([cmd]) => cmd[0])).toEqual(["osascript"]);
  } finally {
    exec.mockRestore();
  }
});
