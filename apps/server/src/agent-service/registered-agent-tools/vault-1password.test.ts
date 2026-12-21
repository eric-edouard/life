import {
  afterEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { existsSync, rmSync, statSync } from "node:fs";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY } from "../../core/clock";
import { SECRETS } from "../../core/secret";
import type { Admitted, Verify } from "../../host/http/auth";
import { admittedPort } from "../../host/http/auth";
import { signInRoutes } from "../../host/http/sign-in-routes";
import { vaultConnectRoute } from "../../host/http/vault-connect-route";
import { vaultRoutes } from "../../host/http/vault-routes";
import {
  readOpenRequestForOwner,
  readPendingOwnerRequests,
} from "../../host/owner-requests/inbox";
import type {
  OpExecResult,
  OpRunner,
} from "../../host/owner-requests/one-password-op";
import {
  clearOnePasswordCache,
  readOnePasswordConnection,
} from "../../host/owner-requests/one-password-vault";
import {
  closeOnePasswordSessions,
  closeSignInSession,
  readSignedInSite,
  signInByHisWord,
} from "../../host/owner-requests/sign-in-by-his-word";
import { readSettingsView } from "../../host/settings/settings-gate";
import { answerRequestForOwner } from "../../memory/owner-requests/answer-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { openAssignment, register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  ahead,
  matterView,
  setup,
  withMatters,
} from "../test-support/test-agent-service";

// Vault 3a offline proof with an injected fake `op` runner and mocked site browser (no real 1Password account, no
// real tokens). Covers admission refusals across all 5 routes, Connect/Disconnect lifecycle, 60 s match cache,
// origin/version/vault/id checks, shared lock with the form, connection generation revocation at every checkpoint
// (before Chrome, while Chrome runs, during code step, and after sign-in), error scrubbing, and absence of status or
// matches from read_settings and read_pending_owner_requests.

const TOKEN = "ops_synthetic_vault_token_42ab";
const TOKEN_TWO = "ops_synthetic_vault_token_99zz";
const PASSWORD = "synthetic-1p-password-83cd";
const CODE = "246810";
const VAULT_ID = "vaultlife123";
const ITEM_ID = "itemacme456";
const OK = 200;
const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const CONFLICT = 409;

type SiteHook = (input: {
  account?: string | undefined;
  password: string;
  url: string;
}) => Promise<unknown>;

let siteHook: SiteHook | undefined;
let enterCodeHook: ((code: string) => Promise<unknown>) | undefined;
const tried: { account?: string; password: string; url: string }[] = [];
const closed: string[] = [];

mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: (): boolean => true,
}));
mock.module("../../host/owner-requests/site-sign-in", () => ({
  signInOnSite: async ({
    account,
    password,
    url,
  }: {
    account?: string;
    password: string;
    url: string;
  }): Promise<unknown> => {
    tried.push({
      ...(account === undefined ? {} : { account }),
      password,
      url,
    });
    if (siteHook !== undefined) {
      return await siteHook({ account, password, url });
    }
    if (password !== PASSWORD) {
      return {
        outcome: "failed",
        why: "the site shows its password form again",
      };
    }
    let isClosed = false;
    const session = {
      close: (): Promise<void> => {
        isClosed = true;
        closed.push(url);
        return Promise.resolve();
      },
      enterCode: async (code: string): Promise<unknown> => {
        if (enterCodeHook !== undefined) {
          return await enterCodeHook(code);
        }
        return code === CODE
          ? { outcome: "signedIn", why: "form gone" }
          : { outcome: "codeNeeded", why: "code again" };
      },
      origin: new URL(url).origin,
      page: {
        isClosed: (): boolean => isClosed,
        origin: new URL(url).origin,
        send: (): Promise<unknown> => Promise.resolve({}),
        session: "fake-session",
      },
    };
    return {
      outcome: url.includes("coded") ? "codeNeeded" : "signedIn",
      session,
      why: "made up",
    };
  },
}));

const VIEWS = [
  matterView("mat_v1", ["obs_v1"]),
  matterView("mat_v2", ["obs_v2"]),
  matterView("mat_v3", ["obs_v3"]),
  matterView("mat_v4", ["obs_v4"]),
  matterView("mat_v5", ["obs_v5"]),
  matterView("mat_v6", ["obs_v6"]),
  matterView("mat_v7", ["obs_v7"]),
  matterView("mat_v8", ["obs_v8"]),
  matterView("mat_v9", ["obs_v9"]),
  matterView("mat_cp1", ["obs_cp1"]),
  matterView("mat_cp2", ["obs_cp2"]),
  matterView("mat_cp3", ["obs_cp3"]),
  matterView("mat_form", ["obs_form"]),
  matterView("mat_1p", ["obs_1p"]),
  matterView("mat_decl1", ["obs_decl1"]),
  matterView("mat_decl2", ["obs_decl2"]),
  matterView("mat_scrub", ["obs_scrub"]),
];

const askedSignIn = async (
  kit: string,
  url: string,
  account: string | null = "avery@example.com"
): Promise<string> => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const worker: AssignmentRow | null = assignmentOf(
    agentService.db,
    openAssignment(agentService, agent, {
      matter: `mat_${kit}`,
      openedBy: "owner",
    })
  );
  if (!worker) {
    throw new Error("no assignment");
  }
  const { id } = await withMatters(VIEWS, () =>
    submitAgentRequest(agentService, worker, {
      ask: "Sign in for the invoice",
      context: "The November invoice is behind a made-up sign-in.",
      deadline: ahead(DAY),
      needs: [
        {
          ...(account === null ? {} : { account }),
          kind: "signin",
          url,
        },
      ],
      options: [
        { id: "sign-in", label: "Sign in", signsIn: true },
        { id: "skip", label: "Use receipt" },
      ],
      question: "Sign in to get the invoice?",
      recommended: "sign-in",
      subject: `obs_${kit}`,
      title: "November invoice",
    })
  );
  return id;
};

const versionOf = (id: string): Promise<string> =>
  withMatters(VIEWS, async (): Promise<string> => {
    const { cardVersion } = await readOpenRequestForOwner(id);
    return cardVersion;
  });

const answerOf = (id: string): string[] | undefined =>
  readAll().get(id)?.answer?.options;

interface FakeOpState {
  binary: string | undefined;
  calls: { args: readonly string[]; env: Record<string, string> }[];
  getHandler?: (
    args: readonly string[],
    env: Record<string, string>
  ) => Promise<OpExecResult> | OpExecResult;
  listHandler?: (
    args: readonly string[],
    env: Record<string, string>
  ) => Promise<OpExecResult> | OpExecResult;
  vaultsHandler?: (
    args: readonly string[],
    env: Record<string, string>
  ) => Promise<OpExecResult> | OpExecResult;
  version: string;
}

const makeFakeOp = (
  over: Partial<FakeOpState> = {}
): { runner: OpRunner; state: FakeOpState } => {
  const state: FakeOpState = {
    binary: "/opt/homebrew/bin/op",
    calls: [],
    version: "2.30.0",
    ...over,
  };
  const runner: OpRunner = {
    exec: async (args, { env }): Promise<OpExecResult> => {
      state.calls.push({ args: [...args], env: { ...env } });
      if (args[0] === "--version") {
        return {
          code: 0,
          stderr: "",
          stdout: `${state.version}\n`,
          timedOut: false,
        };
      }
      if (args[0] === "vault" && args[1] === "list") {
        if (state.vaultsHandler !== undefined) {
          return await state.vaultsHandler(args, env);
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify([{ id: VAULT_ID, name: "Life Vault" }]),
          timedOut: false,
        };
      }
      if (args[0] === "item" && args[1] === "list") {
        if (state.listHandler !== undefined) {
          return await state.listHandler(args, env);
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify([
            {
              additional_information: "avery@example.com",
              category: "LOGIN",
              id: ITEM_ID,
              title: "Acme Billing",
              urls: [{ href: "https://accounts.example.com/login" }],
              vault: { id: VAULT_ID, name: "Life Vault" },
              version: 3,
            },
          ]),
          timedOut: false,
        };
      }
      if (args[0] === "item" && args[1] === "get") {
        if (state.getHandler !== undefined) {
          return await state.getHandler(args, env);
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            additional_information: "avery@example.com",
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "avery@example.com" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme Billing",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID, name: "Life Vault" },
            version: 3,
          }),
          timedOut: false,
        };
      }
      return {
        code: 1,
        stderr: "unexpected command",
        stdout: "",
        timedOut: false,
      };
    },
    findBinary: (): string | undefined => state.binary,
  };
  return { runner, state };
};

/** Real `admittedPort` over signIn + vault + connect routes with synthetic tokens for phone, non-phone app and agent. */
const admittedApp = (runner: OpRunner): Hono => {
  const tokens: Record<string, AuthInfo> = {
    agent: {
      clientId: "paired-agent",
      extra: { agent: "worker" },
      scopes: ["life:read"],
      token: "agent",
    },
    model: {
      clientId: "claude-connector",
      scopes: ["life:read"],
      token: "model",
    },
    phone: {
      clientId: "iphone",
      extra: { phone: true },
      scopes: ["life:read"],
      token: "phone",
    },
  };
  const verify: Verify = (token: string) => {
    const auth = tokens[token];
    if (auth === undefined) {
      return Promise.resolve({ refusal: "invalid", why: "unknown" });
    }
    return Promise.resolve({
      clientId: auth.clientId,
      ...(auth.extra ? { extra: auth.extra } : {}),
      scopes: auth.scopes,
    });
  };
  const routes = new Hono<Admitted>()
    .route("/", signInRoutes(runner))
    .route("/", vaultRoutes(runner))
    .route("/", vaultConnectRoute(runner));
  return admittedPort(routes, verify);
};

const req = (
  app: Hono,
  method: "GET" | "POST",
  path: string,
  token: "agent" | "model" | "none" | "phone" | "wrong",
  body?: Record<string, unknown>
): Promise<Response> =>
  withMatters(VIEWS, () =>
    Promise.resolve(
      app.request(`https://life.example.test${path}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: token === "none" ? {} : { authorization: `Bearer ${token}` },
        method,
      })
    )
  );

afterEach(async () => {
  siteHook = undefined;
  enterCodeHook = undefined;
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
    const stMissing = await (
      await req(missingApp, "GET", "/vault/1password", "phone")
    ).json();
    expect(stMissing).toStrictEqual({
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
    const stOld = await (
      await req(oldApp, "GET", "/vault/1password", "phone")
    ).json();
    expect(stOld).toStrictEqual({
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
    const m1 = await (
      await req(app, "POST", "/sign-in/matches", "phone", { ref: id })
    ).json();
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

describe("POST /sign-in/1password end-to-end, validation, lock and generation revocation", () => {
  test("signs in with one op item get call, handles failed password and code step, supports username fallback", async () => {
    const { runner, state } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    // Direct signedIn
    const id1 = await askedSignIn("v4", "https://accounts.example.com/login");
    const v1 = await versionOf(id1);
    const res1 = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: v1,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id1,
      vaultId: VAULT_ID,
    });
    expect(res1.status).toBe(OK);
    expect(await res1.json()).toStrictEqual({
      outcome: "signedIn",
      why: "made up",
    });
    expect(answerOf(id1)).toStrictEqual(["sign-in"]);
    const getCall = state.calls.find(
      (c) => c.args[0] === "item" && c.args[1] === "get"
    );
    expect(getCall?.args).toStrictEqual([
      "item",
      "get",
      "--vault",
      VAULT_ID,
      "--format",
      "json",
      "--reveal",
      "--",
      ITEM_ID,
    ]);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(PASSWORD);
    expect(await Bun.file(OWNER_REQUESTS).text()).not.toContain(TOKEN);

    // Failed password leaves card open and writes nothing to 1Password
    const wrongPassOp = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [
            { purpose: "USERNAME", value: "avery@example.com" },
            { purpose: "PASSWORD", value: "wrong-password" },
          ],
          id: ITEM_ID,
          title: "Acme Billing",
          urls: [{ href: "https://accounts.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const wrongApp = admittedApp(wrongPassOp.runner);
    await req(wrongApp, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id2 = await askedSignIn("v5", "https://accounts.example.com/login");
    const failRes = await req(wrongApp, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id2),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id2,
      vaultId: VAULT_ID,
    });
    expect(failRes.status).toBe(OK);
    expect(await failRes.json()).toStrictEqual({
      outcome: "failed",
      why: "the site shows its password form again",
    });
    expect(answerOf(id2)).toBeUndefined();
    expect(
      wrongPassOp.state.calls.some(
        (c) => c.args.includes("edit") || c.args.includes("create")
      )
    ).toBe(false);

    // Code step reuses POST /sign-in/code
    const codedOp = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [{ purpose: "PASSWORD", value: PASSWORD }],
          id: ITEM_ID,
          title: "Coded Site",
          urls: [{ href: "https://coded.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const codedApp = admittedApp(codedOp.runner);
    await req(codedApp, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id3 = await askedSignIn(
      "v6",
      "https://coded.example.com/login",
      "fallback@example.com"
    );
    const step1 = await req(codedApp, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id3),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id3,
      vaultId: VAULT_ID,
    });
    expect(step1.status).toBe(OK);
    expect(await step1.json()).toStrictEqual({
      outcome: "codeNeeded",
      why: "made up",
    });
    expect(tried.at(-1)?.account).toBe("fallback@example.com");
    expect(answerOf(id3)).toBeUndefined();

    const step2 = await req(codedApp, "POST", "/sign-in/code", "phone", {
      code: CODE,
      ref: id3,
    });
    expect(step2.status).toBe(OK);
    expect(answerOf(id3)).toStrictEqual(["sign-in"]);
  });

  test("rejects flag-shaped ids, foreign vaults, version/vault/origin/category changes, deleted item, missing password/username before launching Chrome", async () => {
    const id = await askedSignIn(
      "v7",
      "https://accounts.example.com/login",
      null
    );
    const cardVersion = await versionOf(id);
    const triedBefore = tried.length;

    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    // Flag-shaped ids
    for (const bad of [
      { itemId: "--reveal", vaultId: VAULT_ID },
      { itemId: "-x", vaultId: VAULT_ID },
      { itemId: ITEM_ID, vaultId: "--vault" },
    ]) {
      const r = await req(app, "POST", "/sign-in/1password", "phone", {
        cardVersion,
        itemId: bad.itemId,
        itemVersion: "3",
        ref: id,
        vaultId: bad.vaultId,
      });
      expect(r.status).toBe(CONFLICT);
      expect(await r.text()).toContain("invalid 1Password");
    }

    // Foreign vaultId
    const foreign = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: "othervault99",
    });
    expect(foreign.status).toBe(CONFLICT);
    expect(await foreign.text()).toContain("not in the connected");

    // Deleted, version changed, vault moved, origin changed, no password, no username & no card account
    const mutations: [string, OpExecResult, string][] = [
      [
        "deleted",
        {
          code: 1,
          stderr: `"${ITEM_ID}" isn't an item`,
          stdout: "",
          timedOut: false,
        },
        "no longer in the connected",
      ],
      [
        "versionChanged",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 4,
          }),
          timedOut: false,
        },
        "changed in 1Password",
      ],
      [
        "vaultMoved",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: "moved999" },
            version: 3,
          }),
          timedOut: false,
        },
        "moved out of the connected",
      ],
      [
        "originChanged",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "u" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://elsewhere.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no longer for this site",
      ],
      [
        "noPassword",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [{ purpose: "USERNAME", value: "u" }],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no password",
      ],
      [
        "noUsername",
        {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [{ purpose: "PASSWORD", value: PASSWORD }],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        },
        "no username",
      ],
    ];

    for (const [, opRes, expectedWords] of mutations) {
      const m = makeFakeOp({ getHandler: () => opRes });
      const mApp = admittedApp(m.runner);
      await req(mApp, "POST", "/vault/1password/connect", "phone", {
        token: TOKEN,
      });
      const r = await req(mApp, "POST", "/sign-in/1password", "phone", {
        cardVersion,
        itemId: ITEM_ID,
        itemVersion: "3",
        ref: id,
        vaultId: VAULT_ID,
      });
      expect(r.status).toBe(CONFLICT);
      const body = await r.text();
      expect(body).toContain(expectedWords);
      expect(body).not.toContain(PASSWORD);
      expect(body).not.toContain(TOKEN);
    }

    // Chrome was NEVER launched for any of these failures
    expect(tried).toHaveLength(triedBefore);
  });

  test("shares per-card lock with POST /sign-in and releases lock on failure", async () => {
    const id = await askedSignIn("v8", "https://accounts.example.com/login");
    const cardVersion = await versionOf(id);

    let releaseOp: (() => void) | undefined;
    const opStarted = new Promise<void>((resolve) => {
      releaseOp = resolve;
    });
    let finishOp: (() => void) | undefined;
    const opWait = new Promise<void>((resolve) => {
      finishOp = resolve;
    });

    const { runner } = makeFakeOp({
      getHandler: async () => {
        releaseOp?.();
        await opWait;
        return {
          code: 1,
          stderr: "dial tcp: offline",
          stdout: "",
          timedOut: false,
        };
      },
    });
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });

    const first = req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion,
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: VAULT_ID,
    });
    await opStarted;

    // Concurrent form submit on the same card is refused by shared lock
    const concurrentForm = await req(app, "POST", "/sign-in", "phone", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    expect(concurrentForm.status).toBe(CONFLICT);
    expect(await concurrentForm.text()).toContain("already running");

    // Finish first with failure -> lock MUST be released
    finishOp?.();
    expect((await first).status).toBe(CONFLICT);

    // Form submit now succeeds
    const afterFailure = await req(app, "POST", "/sign-in", "phone", {
      cardVersion,
      password: PASSWORD,
      ref: id,
    });
    expect(afterFailure.status).toBe(OK);
    await closeSignInSession(id);
  });

  test("Disconnect and re-Connect revoke in-flight sign-ins at all 3 checkpoints and close 1Password sessions without touching form sessions", async () => {
    // Checkpoint 1: Disconnect during op item get (before Chrome starts)
    let releaseGet: (() => void) | undefined;
    const getWait = new Promise<void>((r) => {
      releaseGet = r;
    });
    let getEntered: (() => void) | undefined;
    const enteredGet = new Promise<void>((r) => {
      getEntered = r;
    });
    const op1 = makeFakeOp({
      getHandler: async () => {
        getEntered?.();
        await getWait;
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            category: "LOGIN",
            fields: [
              { purpose: "USERNAME", value: "avery@example.com" },
              { purpose: "PASSWORD", value: PASSWORD },
            ],
            id: ITEM_ID,
            title: "Acme",
            urls: [{ href: "https://accounts.example.com/login" }],
            vault: { id: VAULT_ID },
            version: 3,
          }),
          timedOut: false,
        };
      },
    });
    const app1 = admittedApp(op1.runner);
    await req(app1, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idCp1 = await askedSignIn(
      "cp1",
      "https://accounts.example.com/login"
    );
    const beforeCp1 = tried.length;
    const cp1Req = req(app1, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(idCp1),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: idCp1,
      vaultId: VAULT_ID,
    });
    await enteredGet;
    await req(app1, "POST", "/vault/1password/disconnect", "phone");
    releaseGet?.();
    const cp1Res = await cp1Req;
    expect(cp1Res.status).toBe(CONFLICT);
    expect(await cp1Res.text()).toContain("disconnected");
    expect(tried).toHaveLength(beforeCp1);

    // Checkpoint 2: Disconnect while Chrome is running (before keeping browser or answering)
    const op2 = makeFakeOp();
    const app2 = admittedApp(op2.runner);
    await req(app2, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idCp2 = await askedSignIn(
      "cp2",
      "https://accounts.example.com/login"
    );
    let cp2Closed = false;
    siteHook = async () => {
      await req(app2, "POST", "/vault/1password/disconnect", "phone");
      return {
        outcome: "signedIn",
        session: {
          close: (): Promise<void> => {
            cp2Closed = true;
            return Promise.resolve();
          },
          enterCode: (): Promise<unknown> =>
            Promise.resolve({ outcome: "signedIn", why: "ok" }),
          origin: "https://accounts.example.com",
          page: {
            isClosed: (): boolean => cp2Closed,
            origin: "https://accounts.example.com",
            send: (): Promise<unknown> => Promise.resolve({}),
            session: "s2",
          },
        },
        why: "signed in",
      };
    };
    const cp2Res = await req(app2, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(idCp2),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: idCp2,
      vaultId: VAULT_ID,
    });
    siteHook = undefined;
    expect(cp2Res.status).toBe(CONFLICT);
    expect(cp2Closed).toBe(true);
    expect(answerOf(idCp2)).toBeUndefined();

    // Checkpoint 3: re-Connect during code step closes browser and refuses to answer card
    const op3 = makeFakeOp({
      getHandler: () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          category: "LOGIN",
          fields: [
            { purpose: "USERNAME", value: "avery@example.com" },
            { purpose: "PASSWORD", value: PASSWORD },
          ],
          id: ITEM_ID,
          title: "Coded",
          urls: [{ href: "https://coded.example.com/login" }],
          vault: { id: VAULT_ID },
          version: 3,
        }),
        timedOut: false,
      }),
    });
    const app3 = admittedApp(op3.runner);
    await req(app3, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const idCp3 = await askedSignIn("cp3", "https://coded.example.com/login");
    expect(
      (
        await req(app3, "POST", "/sign-in/1password", "phone", {
          cardVersion: await versionOf(idCp3),
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: idCp3,
          vaultId: VAULT_ID,
        })
      ).status
    ).toBe(OK);
    const closedBeforeCp3 = closed.length;
    enterCodeHook = async () => {
      // A new Connect bumps generation while enterCode is in flight
      await req(app3, "POST", "/vault/1password/connect", "phone", {
        token: TOKEN_TWO,
      });
      return { outcome: "signedIn", why: "ok" };
    };
    const cp3Res = await req(app3, "POST", "/sign-in/code", "phone", {
      code: CODE,
      ref: idCp3,
    });
    enterCodeHook = undefined;
    expect(cp3Res.status).toBe(CONFLICT);
    expect(await cp3Res.text()).toContain("disconnected");
    expect(closed.length).toBeGreaterThan(closedBeforeCp3);
    expect(answerOf(idCp3)).toBeUndefined();

    // Disconnect closes an already signed-in 1Password session, while leaving a form session open
    const idForm = await askedSignIn(
      "form",
      "https://accounts.example.com/login"
    );
    await withMatters(
      VIEWS,
      async () =>
        await signInByHisWord({
          cardVersion: await versionOf(idForm),
          password: PASSWORD,
          ref: idForm,
        })
    );
    const op4 = makeFakeOp();
    const app4 = admittedApp(op4.runner);
    await req(app4, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id1p = await askedSignIn("1p", "https://accounts.example.com/login");
    expect(
      (
        await req(app4, "POST", "/sign-in/1password", "phone", {
          cardVersion: await versionOf(id1p),
          itemId: ITEM_ID,
          itemVersion: "3",
          ref: id1p,
          vaultId: VAULT_ID,
        })
      ).status
    ).toBe(OK);
    const closedBeforeDisc = closed.length;
    await req(app4, "POST", "/vault/1password/disconnect", "phone");
    // 1Password browser closed; worker read refused
    expect(closed.length).toBe(closedBeforeDisc + 1);
    await expect(readSignedInSite({ ref: id1p })).rejects.toThrow(
      "no signed-in browser"
    );
    // Form browser is still held (not closed by 1Password Disconnect)
    const closedAfterFormCheck = closed.length;
    await closeSignInSession(idForm);
    expect(closed.length).toBe(closedAfterFormCheck + 1);
  });

  test("his own 1Password sign-in on an open card is not blocked by an earlier decline on another card", async () => {
    // Decline one card on mat_decl1, then sign into an already-open card on mat_decl2 with 1Password: allowed
    // Even on the same matter: ask first card, decline it, then open another card? A declined matter blocks new
    // submissions, so test signing in on an already-open card while another card on the same matter is declined:
    const declined = await askedSignIn(
      "decl1",
      "https://accounts.example.com/login"
    );
    const openCard = await askedSignIn(
      "decl2",
      "https://accounts.example.com/login"
    );
    await withMatters(VIEWS, async () => {
      const card = await readOpenRequestForOwner(declined);
      await answerRequestForOwner(
        card,
        { cardVersion: card.cardVersion, options: ["skip"] },
        "connector"
      );
    });
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const res = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(openCard),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: openCard,
      vaultId: VAULT_ID,
    });
    expect(res.status).toBe(OK);
    expect(answerOf(openCard)).toStrictEqual(["sign-in"]);
  });

  test("scrubs revealed secrets if the browser throws an error mentioning them", async () => {
    const { runner } = makeFakeOp();
    const app = admittedApp(runner);
    await req(app, "POST", "/vault/1password/connect", "phone", {
      token: TOKEN,
    });
    const id = await askedSignIn("scrub", "https://accounts.example.com/login");
    siteHook = () =>
      Promise.reject(new Error(`chrome failed with ${PASSWORD} and ${TOKEN}`));
    const res = await req(app, "POST", "/sign-in/1password", "phone", {
      cardVersion: await versionOf(id),
      itemId: ITEM_ID,
      itemVersion: "3",
      ref: id,
      vaultId: VAULT_ID,
    });
    siteHook = undefined;
    expect(res.status).toBe(CONFLICT);
    const body = await res.text();
    expect(body).not.toContain(PASSWORD);
    expect(body).not.toContain(TOKEN);
    expect(body).toContain("[hidden]");
  });
});
