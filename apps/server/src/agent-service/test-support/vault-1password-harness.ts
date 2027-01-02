import "../../test-data/only-in-tests";
import { mock } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { DAY } from "../../core/clock";
import type { Admitted, Verify } from "../../host/http/auth";
import { admittedPort } from "../../host/http/auth";
import { signInRoutes } from "../../host/http/sign-in-routes";
import { vaultConnectRoute } from "../../host/http/vault-connect-route";
import { vaultRoutes } from "../../host/http/vault-routes";
import { readOpenRequestForOwner } from "../../host/open-requests/open-requests";
import type {
  OpExecResult,
  OpRunner,
} from "../../host/site-sign-in/one-password-op";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { openAssignment, register } from "../assignments/assignment-writes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { ahead, matterView, setup, withMatters } from "./test-agent-service";

export const VAULT_TOKEN = "ops_synthetic_vault_token_42ab";
export const VAULT_TOKEN_TWO = "ops_synthetic_vault_token_99zz";
export const VAULT_PASSWORD = "synthetic-1p-password-83cd";
export const VAULT_CODE = "246810";
export const VAULT_ID = "vaultlife123";
export const VAULT_ITEM_ID = "itemacme456";
export const VAULT_OK = 200;
export const VAULT_BAD_REQUEST = 400;
export const VAULT_UNAUTHORIZED = 401;
export const VAULT_FORBIDDEN = 403;
export const VAULT_CONFLICT = 409;

interface Launch {
  onBrowserLaunched: (close: () => Promise<void>) => void;
  shouldAbort: () => boolean;
}
export type VaultSiteHook = (
  input: Launch & {
    account?: string | undefined;
    password: string;
    url: string;
  }
) => Promise<unknown>;

let siteHook: VaultSiteHook | undefined;
let enterCodeHook: ((code: string) => Promise<unknown>) | undefined;
export const vaultTried: { account?: string; password: string; url: string }[] =
  [];
export const vaultClosed: string[] = [];

export const setVaultSiteHook = (hook: VaultSiteHook | undefined): void => {
  siteHook = hook;
};

export const setVaultEnterCodeHook = (
  hook: ((code: string) => Promise<unknown>) | undefined
): void => {
  enterCodeHook = hook;
};

void mock.module("../../memory/asks/sign-in-ready", () => ({
  canSignInNow: (): boolean => true,
}));
void mock.module("../../host/site-sign-in/site-sign-in", () => ({
  signInOnSite: async ({
    account,
    password,
    url,
    onBrowserLaunched,
    shouldAbort,
  }: Launch & {
    account?: string;
    password: string;
    url: string;
  }): Promise<unknown> => {
    vaultTried.push({
      ...(account === undefined ? {} : { account }),
      password,
      url,
    });
    if (siteHook !== undefined) {
      return await siteHook({
        account,
        password,
        url,
        onBrowserLaunched,
        shouldAbort,
      });
    }
    if (password !== VAULT_PASSWORD) {
      return {
        outcome: "failed",
        why: "the site shows its password form again",
      };
    }
    let isClosed = false;
    const session = {
      approveRedirect: (_targetOrigin: string): Promise<unknown> =>
        Promise.resolve({
          outcome: "signedIn",
          why: "the site shows an active session",
        }),
      close: (): Promise<void> => {
        isClosed = true;
        vaultClosed.push(url);
        return Promise.resolve();
      },
      currentOrigin: (): Promise<string> =>
        Promise.resolve(new URL(url).origin),
      enterCode: async (code: string): Promise<unknown> => {
        if (enterCodeHook !== undefined) {
          return await enterCodeHook(code);
        }
        return code === VAULT_CODE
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

export const VAULT_VIEWS = [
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
  matterView("mat_closed-code", ["obs_closed-code"]),
  matterView("mat_form", ["obs_form"]),
  matterView("mat_1p", ["obs_1p"]),
  matterView("mat_decl1", ["obs_decl1"]),
  matterView("mat_decl2", ["obs_decl2"]),
  matterView("mat_scrub", ["obs_scrub"]),
];

export const vaultAskedSignIn = async (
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
  const { id } = await withMatters(VAULT_VIEWS, () =>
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
      push: "none",
      recommended: "sign-in",
      subject: `obs_${kit}`,
      title: "November invoice",
    })
  );
  return id;
};

export const vaultVersionOf = (id: string): Promise<string> =>
  withMatters(VAULT_VIEWS, async (): Promise<string> => {
    const { cardVersion } = await readOpenRequestForOwner(id);
    return cardVersion;
  });

export const vaultAnswerOf = (id: string): string[] | undefined =>
  readAll().get(id)?.answer?.options;

export interface FakeOpState {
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

export const makeVaultFakeOp = (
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
              id: VAULT_ITEM_ID,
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
              { purpose: "PASSWORD", value: VAULT_PASSWORD },
            ],
            id: VAULT_ITEM_ID,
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
export const vaultAdmittedApp = (runner: OpRunner): Hono => {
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

export const vaultReq = (
  app: Hono,
  method: "GET" | "POST",
  path: string,
  token: "agent" | "model" | "none" | "phone" | "wrong",
  body?: Record<string, unknown>
): Promise<Response> =>
  withMatters(VAULT_VIEWS, () =>
    Promise.resolve(
      app.request(`https://life.example.test${path}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: token === "none" ? {} : { authorization: `Bearer ${token}` },
        method,
      })
    )
  );
