// Proof of concept: not part of Life (README.md). Life's connector as this POC reaches it: pairing, tokens, tools, polls.

import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Refused } from "./asks";

export const DIR =
  process.env.T3_LIFE_POC_DIR ??
  join(homedir(), "Library/Application Support/t3-life-poc");
const LIFE = process.env.LIFE_URL ?? "http://127.0.0.1:46200";
const REDIRECT = "http://127.0.0.1/t3-life-poc";

export const readJson = <T>(path: string, fallback: T): T =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;

/** Written aside, then renamed over: another process reading it (the watcher, a wait being saved) never sees half of it. */
export const writeJson = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  const aside = `${path}.${process.pid}.tmp`;
  writeFileSync(aside, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(aside, path);
};

interface Auth {
  access?: string;
  client: string;
  expires?: number;
  refresh: string;
  resource: string;
}
const authPath = join(DIR, "auth.json");

/** The issuer's endpoints, reached on this Mac (the public origin's paths, served locally too). */
async function issuer() {
  const meta = (await (
    await fetch(`${LIFE}/.well-known/oauth-protected-resource/mcp`)
  ).json()) as { authorization_servers: string[]; resource: string };
  const path = new URL(meta.authorization_servers[0] as string).pathname;
  return { base: `${LIFE}${path}/oauth2`, resource: meta.resource };
}

async function saveTokens(res: Response, client: string, resource: string) {
  const t = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
  };
  if (!(t.access_token && t.refresh_token)) {
    throw new Error(`Life refused the token: ${JSON.stringify(t)}`);
  }
  const auth: Auth = {
    access: t.access_token,
    client,
    expires: Date.now() + (t.expires_in ?? 3600) * 1000 - 60_000,
    refresh: t.refresh_token,
    resource,
  };
  writeJson(authPath, auth);
  return auth;
}

/** Pairs this POC once, with a code from `bun life pair <agent>`: register, approve with the code, swap for tokens. */
export async function pair(code: string) {
  const { base, resource } = await issuer();
  const reg = (await (
    await fetch(`${base}/register`, {
      body: JSON.stringify({
        client_name: "T3 Life POC",
        redirect_uris: [REDIRECT],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  ).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const form = new URLSearchParams({
    client_id: reg.client_id,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    pairing: code,
    redirect_uri: REDIRECT,
    resource,
    response_type: "code",
  });
  const approved = await fetch(`${base}/authorize`, {
    body: form,
    method: "POST",
    redirect: "manual",
  });
  const back = approved.headers.get("location");
  const got = back ? new URL(back).searchParams.get("code") : null;
  if (!got) {
    throw new Error(
      `Pairing refused (${approved.status}): wrong or expired code`
    );
  }
  await saveTokens(
    await fetch(`${base}/token`, {
      body: new URLSearchParams({
        client_id: reg.client_id,
        code: got,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT,
        resource,
      }),
      method: "POST",
    }),
    reg.client_id,
    resource
  );
  console.log(`Paired. Tokens in ${authPath}`);
}

/** A refresh under way: held polls run side by side, and a refresh token is spent once. */
let refreshing: Promise<string> | undefined;

async function accessToken() {
  const auth = readJson<Auth | null>(authPath, null);
  if (!auth) {
    throw new Error(
      "Not paired: run `bun tools/t3-life-poc/poc.ts pair <code>`"
    );
  }
  if (auth.access && (auth.expires ?? 0) > Date.now()) {
    return auth.access;
  }
  refreshing ??= (async () => {
    const { base } = await issuer();
    const fresh = await saveTokens(
      await fetch(`${base}/token`, {
        body: new URLSearchParams({
          client_id: auth.client,
          grant_type: "refresh_token",
          refresh_token: auth.refresh,
        }),
        method: "POST",
      }),
      auth.client,
      auth.resource
    );
    return fresh.access as string;
  })().finally(() => {
    refreshing = undefined;
  });
  return await refreshing;
}

const INVALID_PARAMS = -32_602;

/** One JSON-RPC request to the connector's /mcp; an SSE answer is read for its one message. */
export async function rpc(
  method: string,
  params: unknown,
  signal?: AbortSignal
) {
  const res = await fetch(`${LIFE}/mcp`, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${await accessToken()}`,
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    method: "POST",
    signal,
  });
  const body = await res.text();
  const json = body.startsWith("{")
    ? body
    : (body
        .split("\n")
        .find((l) => l.startsWith("data:"))
        ?.slice(5) ?? "{}");
  const msg = JSON.parse(json) as {
    error?: { code: number; message: string };
    result?: unknown;
  };
  if (msg.error?.code === INVALID_PARAMS) {
    throw new Refused(`${method}: ${msg.error.message}`);
  }
  if (msg.error || !res.ok) {
    throw new Error(`${method}: ${msg.error?.message ?? res.status}`);
  }
  return msg.result;
}

/** A tool's answer, parsed when it is JSON. */
/**
 * A connector read comes inside Life's data tag (`<life-data …>`, `core/data-tag.ts`), there for a model to read it as
 * data. This script is code, not a model: it reads what is inside.
 */
const DATA_TAGGED = /^<life-data [^>]*>\n([\s\S]*)\n<\/life-data>$/;
export const untaggedOf = (text: string) => DATA_TAGGED.exec(text)?.[1] ?? text;

export async function tool(name: string, args: Record<string, unknown>) {
  const r = (await rpc("tools/call", { arguments: args, name })) as {
    content: { text?: string }[];
    isError?: boolean;
  };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  if (r.isError) {
    // "Not done: …" is Life's own refusal; anything else (its desk unreachable while it restarts) an outage.
    throw new (text.startsWith("Not done") ? Refused : Error)(
      `${name}: ${text}`
    );
  }
  try {
    return JSON.parse(untaggedOf(text)) as unknown;
  } catch {
    return text;
  }
}

export interface Polled {
  cursor: string;
  events: {
    data: Record<string, unknown>;
    eventId: string;
    name: string;
    timestamp: string;
  }[];
  hasMore: boolean;
}
/** One poll past `cursor`; with `hold`, Life holds it until news, `hold.wait` ms, or `hold.signal` aborts. */
export const poll = (
  name: string,
  args: unknown,
  cursor: string | undefined,
  hold?: { signal?: AbortSignal; wait: number }
) =>
  rpc(
    "events/poll",
    {
      arguments: args ?? {},
      cursor: cursor ?? null,
      name,
      ...(hold && { wait: hold.wait }),
    },
    hold?.signal
  ) as Promise<Polled>;

/** Whether Life answers at all: its connector's public metadata, no token. */
export const isLifeUp = () =>
  fetch(`${LIFE}/.well-known/oauth-protected-resource/mcp`, {
    signal: AbortSignal.timeout(5000),
  }).then(
    (r) => r.ok,
    () => false
  );
