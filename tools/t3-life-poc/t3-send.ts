// Sends into T3 threads: a busy thread's running turn is steered, an idle one starts; nothing is ever queued behind a
// turn (his ruling of 4 Dec 2026). `t3 thread send` can only queue, so this calls T3's own MCP tool, `t3_thread_send`
// with `mode: "auto"`, as a full-access MCP client this script signs in once, locally, through T3's OAuth.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where a send went: into the running turn, or a new one on an idle thread. */
export type Delivery = "steered" | "started" | "queued" | "restarted";

interface Client {
  expires: number;
  token: string;
}

/** Re-signed in a day before T3's 30-day MCP session ends. */
const RENEW_MS = 24 * 3_600_000;
const REDIRECT = "http://127.0.0.1/t3-life-poc";

const json = async (res: Response) => {
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`T3 ${res.url}: ${res.status} ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** T3's server origin, from its runtime file: on this Mac only, so its tokens never leave it. */
export function originOf(t3Home: string) {
  const { origin } = JSON.parse(
    readFileSync(join(t3Home, "userdata/server-runtime.json"), "utf8")
  ) as { origin: string };
  if (!LOOPBACK.has(new URL(origin).hostname)) {
    throw new Error(`T3's origin is not on this Mac: ${origin}`);
  }
  return origin;
}

/** T3's token answer as a client, refused unless it holds a token and its lifetime. */
export function clientOf(
  t: { access_token?: unknown; expires_in?: unknown },
  now: number
): Client {
  if (
    !(
      typeof t.access_token === "string" &&
      t.access_token &&
      typeof t.expires_in === "number"
    )
  ) {
    throw new Error("T3 gave no MCP token");
  }
  return { expires: now + t.expires_in * 1000, token: t.access_token };
}

/** The kept client at `path`: none when missing, torn or not one (signed in again). */
export function readClient(path: string): Client | undefined {
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as Partial<Client>;
    return typeof c.token === "string" && typeof c.expires === "number"
      ? (c as Client)
      : undefined;
  } catch {
    // Missing or torn: signed in again.
  }
}

/** Keeps `c` at `path`, 0600, whole: written aside, then renamed over (two processes may sign in at once). */
function writeClient(path: string, c: Client) {
  mkdirSync(join(path, ".."), { recursive: true });
  const aside = `${path}.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(aside, `${JSON.stringify(c)}\n`, { mode: 0o600 });
  renameSync(aside, path);
  return c;
}

/**
 * Signs in as a full-access MCP client: registers, has a 2-minute CLI session approve (the same approval T3's page
 * gives), swaps the code for a 30-day token.
 */
async function signIn(
  t3: string,
  t3Home: string,
  origin: string
): Promise<Client> {
  const { resource } = await json(
    await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)
  );
  const { client_id } = await json(
    await fetch(`${origin}/oauth/mcp/register`, {
      body: JSON.stringify({
        client_name: "T3 Life POC watcher",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  );
  const verifier = randomBytes(32).toString("base64url");
  const authorization = {
    client_id,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    redirect_uri: REDIRECT,
    resource,
    response_type: "code",
  };
  const p = Bun.spawn(
    [
      t3,
      "auth",
      "session",
      "issue",
      "--ttl",
      "2m",
      "--label",
      "T3 Life POC approval",
      "--token-only",
    ],
    { env: { ...process.env, T3CODE_HOME: t3Home }, stdout: "pipe" }
  );
  const approver = (await new Response(p.stdout).text()).trim();
  if ((await p.exited) !== 0 || !approver) {
    throw new Error("t3 auth session issue failed");
  }
  const headers = {
    authorization: `Bearer ${approver}`,
    "content-type": "application/json",
  };
  const { csrfToken } = await json(
    await fetch(`${origin}/oauth/mcp/approval`, {
      body: JSON.stringify(authorization),
      headers,
      method: "POST",
    })
  );
  const { redirectTo } = await json(
    await fetch(`${origin}/oauth/mcp/decision`, {
      body: JSON.stringify({
        authorization,
        decision: { _tag: "browser-session", access: "full-access", csrfToken },
      }),
      headers,
      method: "POST",
    })
  );
  const t = await json(
    await fetch(`${origin}/oauth/mcp/token`, {
      body: new URLSearchParams({
        client_id,
        code: new URL(redirectTo).searchParams.get("code") ?? "",
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT,
        resource,
      }),
      method: "POST",
    })
  );
  return clientOf(t, Date.now());
}

/** Calls `t3_thread_send` through `t3 acp-mcp-call` (T3's one-shot MCP client): its result, or the failure's text. */
async function callSend(
  t3: string,
  origin: string,
  token: string,
  args: object
) {
  const p = Bun.spawn([t3, "acp-mcp-call", "t3_thread_send", "-"], {
    env: {
      ...process.env,
      T3_ACP_MCP_AUTHORIZATION: `Bearer ${token}`,
      T3_ACP_MCP_ENDPOINT: `${origin}/mcp`,
    },
    stderr: "pipe",
    stdin: new Blob([JSON.stringify(args)]),
    stdout: "pipe",
  });
  const out = await new Response(p.stdout).text();
  if ((await p.exited) !== 0) {
    return { failure: await new Response(p.stderr).text() };
  }
  const r = JSON.parse(out) as {
    content?: { text?: string }[];
    isError?: boolean;
    structuredContent?: { delivery: Delivery; runId: string };
  };
  return r.isError || !r.structuredContent
    ? { failure: r.content?.map((c) => c.text ?? "").join("\n") ?? out }
    : { sent: r.structuredContent };
}

/** How a send reaches T3: its call, and its sign-in (made up in tests). */
export interface Io {
  callSend: (
    token: string,
    args: object
  ) => Promise<{
    failure?: string;
    sent?: { delivery: Delivery; runId: string };
  }>;
  signIn: () => Promise<Client>;
}

/**
 * Posts `message` into `thread`: a running turn takes it at once (steered), an idle thread starts a turn. Its run id and
 * delivery. `dir` keeps the MCP client's token (`t3-mcp.json`, 0600); a refused token (revoked, expired) is signed in
 * again once.
 */
export async function sendToThread(
  o: { dir: string; t3: string; t3Home: string },
  thread: string,
  message: string,
  io: Io = ioOf(o)
) {
  const path = join(o.dir, "t3-mcp.json");
  const fresh = async () => writeClient(path, await io.signIn());
  const kept = readClient(path);
  const client =
    kept && kept.expires - Date.now() >= RENEW_MS ? kept : await fresh();
  const args = { message, mode: "auto", threadId: thread };
  let r = await io.callSend(client.token, args);
  if (r.failure?.includes("HTTP 401")) {
    r = await io.callSend((await fresh()).token, args);
  }
  if (!r.sent) {
    throw new Error(`t3_thread_send ${thread}: ${r.failure?.slice(0, 300)}`);
  }
  return { delivery: r.sent.delivery, run: r.sent.runId };
}

const ioOf = (o: { t3: string; t3Home: string }): Io => ({
  callSend: (token, args) => callSend(o.t3, originOf(o.t3Home), token, args),
  signIn: () => signIn(o.t3, o.t3Home, originOf(o.t3Home)),
});
