import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, rmSync, statSync } from "node:fs";

import { z } from "zod";

import { clock } from "../../core/clock";
import { SECRETS } from "../../core/secret";
import { readPendingOwnerRequests } from "../../host/open-requests/open-requests";
import { readSettingsView } from "../../host/setup/settings-view";
import type { OpExecResult } from "../../host/site-sign-in/one-password-op";
import {
  clearOnePasswordCache,
  readOnePasswordConnection,
} from "../../host/site-sign-in/one-password-vault";
import { closeOnePasswordSessions } from "../../host/site-sign-in/sign-in-by-his-word";
import { withMatters } from "../test-support/test-agent-service";
import {
  makeVaultFakeOp as makeFakeOp,
  setVaultEnterCodeHook,
  setVaultSiteHook,
  VAULT_BAD_REQUEST as BAD_REQUEST,
  VAULT_CONFLICT as CONFLICT,
  VAULT_FORBIDDEN as FORBIDDEN,
  VAULT_ID,
  VAULT_ITEM_ID as ITEM_ID,
  VAULT_OK as OK,
  VAULT_TOKEN as TOKEN,
  VAULT_UNAUTHORIZED as UNAUTHORIZED,
  VAULT_VIEWS as VIEWS,
  vaultAdmittedApp as admittedApp,
  vaultAskedSignIn as askedSignIn,
  vaultReq as req,
  vaultVersionOf as versionOf,
} from "../test-support/vault-1password-harness";

afterEach(async () => {
  setVaultSiteHook(undefined);
  setVaultEnterCodeHook(undefined);
  setSystemTime();
  await closeOnePasswordSessions();
  clearOnePasswordCache();
  rmSync(SECRETS.onePassword, { force: true });
});

describe("admission across all 5 Vault 3a routes", () => {
  test("refuses no token, wrong token, paired agent, and model connector / non-phone app on his token", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    const id = await askedSignIn("v1", "https://accounts.example.com/login");
    const cardVersion = await versionOf(id);

    const cases: {
      body?: Record<string, unknown>;
      method: "GET" | "POST";
      path: string;
    }[] = [
      { method: "GET", path: "/vault/1password" },
      {
        body: { enabled: true },
        method: "POST",
        path: "/vault/1password/auto-sign-in",
      },
      {
        body: { token: TOKEN },
        method: "POST",
        path: "/vault/1password/connect",
      },
      { method: "POST", path: "/vault/1password/disconnect" },
      { body: { ref: id }, method: "POST", path: "/sign-in/matches" },
      {
        body: {
          cardVersion,
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: id,
          vaultId: VAULT_ID,
        },
        method: "POST",
        path: "/sign-in/1password",
      },
    ];

    for (const c of cases) {
      expect((await req(app, c.method, c.path, "none", c.body)).status).toBe(
        UNAUTHORIZED
      );
      expect((await req(app, c.method, c.path, "wrong", c.body)).status).toBe(
        UNAUTHORIZED
      );
      expect((await req(app, c.method, c.path, "agent", c.body)).status).toBe(
        FORBIDDEN
      );
      expect((await req(app, c.method, c.path, "model", c.body)).status).toBe(
        FORBIDDEN
      );
    }
    expect(existsSync(SECRETS.onePassword)).toBe(false);
  });
});

describe("Connect, status, Disconnect and secret hygiene", () => {
  test("validates op version and vault count, writes 0600 SECRETS.onePassword, keeps status out of read_settings", async () => {
    // op missing
    const missing = makeFakeOp({ binary: undefined });
    const missingApp = admittedApp(missing.runner);
    const stMissing = z
      .unknown()
      .parse(
        await (await req(missingApp, "GET", "/vault/1password", "phone")).json()
      );
    expect(stMissing).toStrictEqual({
      autoSignIn: false,
      connected: false,
      opFound: false,
      opSupported: false,
    });
    const connectMissing = await req(
      missingApp,
      "POST",
      "/vault/1password/connect",
      "phone",
      { token: TOKEN }
    );
    expect(connectMissing.status).toBe(CONFLICT);
    expect(await connectMissing.text()).toContain("not installed");

    // op too old
    const old = makeFakeOp({ version: "2.17.9" });
    const oldApp = admittedApp(old.runner);
    const stOld = z
      .unknown()
      .parse(
        await (await req(oldApp, "GET", "/vault/1password", "phone")).json()
      );
    expect(stOld).toStrictEqual({
      autoSignIn: false,
      connected: false,
      opFound: true,
      opSupported: false,
      opVersion: "2.17.9",
    });
    const connectOld = await req(
      oldApp,
      "POST",
      "/vault/1password/connect",
      "phone",
      { token: TOKEN }
    );
    expect(connectOld.status).toBe(CONFLICT);
    expect(await connectOld.text()).toContain("2.18");

    // 0 vaults refused, nothing kept
    const zero = makeFakeOp({
      vaultsHandler: () => ({
        code: 0,
        stderr: "",
        stdout: "[]",
        timedOut: false,
      }),
    });
    expect(
      (
        await req(
          admittedApp(zero.runner),
          "POST",
          "/vault/1password/connect",
          "phone",
          { token: TOKEN }
        )
      ).status
    ).toBe(CONFLICT);
    expect(existsSync(SECRETS.onePassword)).toBe(false);

    // 2 vaults refused, nothing kept
    const two = makeFakeOp({
      vaultsHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify([
          { id: "v1", name: "One" },
          { id: "v2", name: "Two" },
        ]),
        timedOut: false,
      }),
    });
    const twoRes = await req(
      admittedApp(two.runner),
      "POST",
      "/vault/1password/connect",
      "phone",
      { token: TOKEN }
    );
    expect(twoRes.status).toBe(CONFLICT);
    expect(await twoRes.text()).toContain("more than one vault");
    expect(existsSync(SECRETS.onePassword)).toBe(false);

    // Wrong token refused and scrubbed
    const wrong = makeFakeOp({
      vaultsHandler: () => ({
        code: 1,
        stderr: `401 unauthorized token ${TOKEN}`,
        stdout: "",
        timedOut: false,
      }),
    });
    const wrongRes = await req(
      admittedApp(wrong.runner),
      "POST",
      "/vault/1password/connect",
      "phone",
      { token: TOKEN }
    );
    expect(wrongRes.status).toBe(CONFLICT);
    expect(await wrongRes.text()).not.toContain(TOKEN);
    expect(existsSync(SECRETS.onePassword)).toBe(false);

    // 1 vault succeeds
    const good = makeFakeOp();
    const app = admittedApp(good.runner);
    const connected = await req(
      app,
      "POST",
      "/vault/1password/connect",
      "phone",
      { token: TOKEN }
    );
    expect(connected.status).toBe(OK);
    const connectedJson: unknown = await connected.json();
    expect(connectedJson).toStrictEqual({
      autoSignIn: false,
      connected: true,
      opFound: true,
      opSupported: true,
      opVersion: "2.30.0",
      vaultName: "Life Vault",
    });
    expect(JSON.stringify(connectedJson)).not.toContain(TOKEN);
    expect(statSync(SECRETS.onePassword).mode % 0o1000).toBe(0o600);
    expect(readOnePasswordConnection()?.vaultId).toBe(VAULT_ID);

    // Never in read_settings
    const settingsText = JSON.stringify(await readSettingsView({}));
    expect(settingsText).not.toContain("Life Vault");
    expect(settingsText).not.toContain(TOKEN);
    expect(settingsText).not.toContain("1password");

    // Disconnect deletes file
    const disc = await req(app, "POST", "/vault/1password/disconnect", "phone");
    expect(disc.status).toBe(OK);
    expect(await disc.json()).toStrictEqual({
      autoSignIn: false,
      connected: false,
      opFound: true,
      opSupported: true,
      opVersion: "2.30.0",
    });
    expect(existsSync(SECRETS.onePassword)).toBe(false);
  });
});

describe("an op runner that throws with the token in its words", () => {
  test("neither the match list nor a 1Password sign-in returns the token", async () => {
    const thrown = (): never => {
      throw new Error(`op crashed holding ${TOKEN}`);
    };
    const { runner } = makeFakeOp({
      getHandler: thrown,
      listHandler: thrown,
    });
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id = await askedSignIn("v9", "https://accounts.example.com/login");
    const listed = await (
      await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
    ).text();
    expect(listed).not.toContain(TOKEN);
    expect(listed).toContain("[hidden]");
    const used = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: VAULT_ID,
    });
    const words = await used.text();
    expect(used.status).toBe(CONFLICT);
    expect(words).not.toContain(TOKEN);
    expect(words).toContain("[hidden]");
  });
});

describe("matches route, 60 s cache, and absence from other reads", () => {
  test("matches open worker card origin, caches 60 s, clears on refresh/disconnect, never appears in read_pending_owner_requests", async () => {
    const { runner, state } = makeFakeOp();
    const app = admittedApp(runner);
    const id = await askedSignIn("v2", "https://accounts.example.com/login");
    let t = clock().getTime();

    // Rejects extra `url` field (strict body: server always reads card origin)
    expect(
      (
        await req(app, "POST", "/sign-in/matches", "phone", {
          ref: id,
          url: "https://evil.example.test",
        })
      ).status
    ).toBe(BAD_REQUEST);

    // Not connected -> quiet empty matches
    expect(
      await (
        await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
      ).json()
    ).toStrictEqual({ matches: [] });

    // Connect
    expect(
      (
        await req(app, "POST", "/vault/1password/connect", "phone", {
          token: TOKEN,
        })
      ).status
    ).toBe(OK);

    const listCalls = (): number =>
      state.calls.filter((c) => c.args[0] === "item" && c.args[1] === "list")
        .length;

    // First match read calls op item list once
    const m1 = z
      .unknown()
      .parse(
        await (
          await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
        ).json()
      );
    expect(m1).toStrictEqual({
      matches: [
        {
          itemId: ITEM_ID,
          itemVersion: "3",
          source: "1password",
          title: "Acme Billing",
          username: "avery@example.com",
          vaultId: VAULT_ID,
        },
      ],
    });
    expect(listCalls()).toBe(1);

    // Matches never appear in read_pending_owner_requests
    const pendingText = JSON.stringify(
      await withMatters(VIEWS, () => readPendingOwnerRequests(50))
    );
    expect(pendingText).not.toContain(ITEM_ID);
    expect(pendingText).not.toContain("Acme Billing");
    expect(pendingText).not.toContain(VAULT_ID);

    // Within 60 s: cached, no second op item list
    t += 30_000;
    setSystemTime(new Date(t));
    await req(app, "POST", "/sign-in/matches", "phone", { ref: id });
    expect(listCalls()).toBe(1);

    // refresh: true bypasses cache
    await req(app, "POST", "/sign-in/matches", "phone", {
      ref: id,
      refresh: true,
    });
    expect(listCalls()).toBe(2);

    // Past 60 s: expires and lists again
    t += 61_000;
    setSystemTime(new Date(t));
    await req(app, "POST", "/sign-in/matches", "phone", { ref: id });
    expect(listCalls()).toBe(3);

    // Disconnect clears cache and returns empty matches
    await req(app, "POST", "/vault/1password/disconnect", "phone");
    expect(
      await (
        await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
      ).json()
    ).toStrictEqual({ matches: [] });
  });

  test("returns named 1Password failures on match list without hiding the form", async () => {
    const failureCases: [string, OpExecResult, string][] = [
      [
        "timeout",
        { code: 1, stderr: "", stdout: "", timedOut: true },
        "timed out",
      ],
      [
        "offline",
        {
          code: 1,
          stderr: "dial tcp: no such host",
          stdout: "",
          timedOut: false,
        },
        "offline",
      ],
      [
        "revoked",
        {
          code: 1,
          stderr: `401 invalid service account token ${TOKEN}`,
          stdout: "",
          timedOut: false,
        },
        "revoked",
      ],
      [
        "rateLimit",
        {
          code: 1,
          stderr: "429 Too Many Requests: daily limit exceeded",
          stdout: "",
          timedOut: false,
        },
        "rate limit",
      ],
    ];
    const id = await askedSignIn("v3", "https://accounts.example.com/login");
    for (const [, res, needle] of failureCases) {
      const { runner } = makeFakeOp({ listHandler: () => res });
      const app = admittedApp(runner);
      await req(app, "POST", "/vault/1password/connect", "phone", {
        token: TOKEN,
      });
      const body = z
        .object({ error: z.string().optional(), matches: z.array(z.unknown()) })
        .parse(
          await (
            await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
          ).json()
        );
      expect(body.matches).toStrictEqual([]);
      expect(body.error?.toLowerCase()).toContain(needle);
      expect(body.error).not.toContain(TOKEN);
    }
  });
});
