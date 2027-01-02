import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { Hono } from "hono";

import { SECRETS } from "../../core/secret";
import type { Admitted } from "../http/auth";
import { signInRoutes } from "../http/sign-in-routes";
import type { OpExecResult, OpRunner } from "./one-password-op";
import {
  clearOnePasswordCache,
  connectOnePassword,
  disconnectOnePassword,
  fetchOnePasswordOtp,
} from "./one-password-vault";

const VAULT = "vaultotp123";
const ITEM = "itemotp456";
const ORIGIN = "https://accounts.example.com";
const TOKEN = "ops_synthetic_otp_token_9911";
const OTP = "482910";

const ok = (stdout: string): Promise<OpExecResult> =>
  Promise.resolve({
    code: 0,
    stderr: "",
    stdout,
    timedOut: false,
  });

const makeRunner = (
  itemOverride: Record<string, unknown> = {},
  otpStdout = `${OTP}\n`
): { calls: string[][]; runner: OpRunner } => {
  const calls: string[][] = [];
  const runner: OpRunner = {
    exec: (args): Promise<OpExecResult> => {
      calls.push([...args]);
      if (args[0] === "--version") {
        return ok("2.30.0\n");
      }
      if (args[0] === "vault" && args[1] === "list") {
        return ok(JSON.stringify([{ id: VAULT, name: "Life" }]));
      }
      if (args.includes("--otp")) {
        return ok(otpStdout);
      }
      if (args[0] === "item" && args[1] === "get") {
        return ok(
          JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "avery@example.com" },
              { purpose: "PASSWORD", value: "synthetic-pass-77" },
              { id: "otp1", label: "one-time password", type: "OTP" },
            ],
            id: ITEM,
            title: "Example",
            urls: [{ href: `${ORIGIN}/login` }],
            vault: { id: VAULT, name: "Life" },
            version: "5",
            ...itemOverride,
          })
        );
      }
      return Promise.resolve({
        code: 1,
        stderr: "unexpected",
        stdout: "",
        timedOut: false,
      });
    },
    findBinary: () => "/usr/local/bin/op",
  };
  return { calls, runner };
};

afterEach(async () => {
  clearOnePasswordCache();
  rmSync(SECRETS.onePassword, { force: true });
  await disconnectOnePassword();
});

describe("fetchOnePasswordOtp", () => {
  test("reads a unique bound OTP without leaking secrets on success", async () => {
    const { calls, runner } = makeRunner();
    await connectOnePassword(TOKEN, { runner });
    const result = await fetchOnePasswordOtp({
      itemId: ITEM,
      itemVersion: "5",
      origin: ORIGIN,
      runner,
      vaultId: VAULT,
    });
    expect(result.code).toBe(OTP);
    expect(result.secrets).toContain(TOKEN);
    expect(result.secrets).toContain(OTP);
    expect(calls.some((args) => args.includes("--otp"))).toBe(true);
    // Metadata check never passes --reveal.
    const metaCall = calls.find(
      (args) => args[0] === "item" && args.includes("--format")
    );
    expect(metaCall?.includes("--reveal")).toBe(false);
  });

  test("refuses missing, ambiguous, stale, wrong-vault, and wrong-origin OTPs", async () => {
    const cases: [string, Record<string, unknown>, string, string, string][] = [
      [
        "missing OTP",
        { fields: [{ purpose: "PASSWORD", value: "synthetic-pass-77" }] },
        VAULT,
        "5",
        "no one-time code",
      ],
      [
        "ambiguous OTP",
        {
          fields: [
            { purpose: "PASSWORD", value: "synthetic-pass-77" },
            { id: "otp1", type: "OTP" },
            { id: "otp2", type: "OTP" },
          ],
        },
        VAULT,
        "5",
        "more than one one-time code",
      ],
      ["stale item version", { version: "6" }, VAULT, "5", "changed"],
      [
        "wrong origin",
        { urls: [{ href: "https://evil.example.com" }] },
        VAULT,
        "5",
        "no longer for this site",
      ],
      ["wrong vault", {}, "othervault", "5", "not in the connected"],
    ];
    for (const [, override, vaultId, version, expected] of cases) {
      const { calls, runner } = makeRunner(override);
      await connectOnePassword(TOKEN, { runner });
      await expect(
        fetchOnePasswordOtp({
          itemId: ITEM,
          itemVersion: version,
          origin: ORIGIN,
          runner,
          vaultId,
        })
      ).rejects.toThrow(expected);
      expect(calls.some((args) => args.includes("--otp"))).toBe(false);
    }
  });
});

describe("sign-in route admission for OTP and one-attempt approval", () => {
  const appWith = (role: "agent" | "phone"): Hono<Admitted> => {
    const app = new Hono<Admitted>();
    app.use("*", (c, next) => {
      c.set("auth", {
        clientId: role,
        extra: role === "phone" ? { phone: true } : { agent: "worker_1" },
        scopes: [],
        token: `tok_${role}`,
      } as Admitted["Variables"]["auth"]);
      return next();
    });
    return app.route("/", signInRoutes());
  };

  test("non-owner callers get 403 on /sign-in/code/1password and /sign-in/approve", async () => {
    const app = appWith("agent");
    const otpRes = await app.request("/sign-in/code/1password", {
      body: JSON.stringify({
        cardVersion: "v1",
        challengeOrigin: ORIGIN,
        itemId: ITEM,
        itemVersion: "5",
        ref: "req_1",
        vaultId: VAULT,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(otpRes.status).toBe(403);

    const approveRes = await app.request("/sign-in/approve", {
      body: JSON.stringify({
        approvalKind: "redirect",
        cardVersion: "v1",
        ref: "req_1",
        targetOrigin: "https://app.example.com",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(approveRes.status).toBe(403);
  });

  test("malformed bodies get 400 on /sign-in/code/1password and /sign-in/approve", async () => {
    const app = appWith("phone");
    const badOtp = await app.request("/sign-in/code/1password", {
      body: JSON.stringify({ ref: "req_1" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(badOtp.status).toBe(400);

    const badApprove = await app.request("/sign-in/approve", {
      body: JSON.stringify({
        approvalKind: "credentials",
        cardVersion: "v1",
        ref: "req_1",
        targetOrigin: "https://app.example.com",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(badApprove.status).toBe(400);
  });
});
