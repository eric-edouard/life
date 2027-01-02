import { readFileSync } from "node:fs";

import { z } from "zod";

import dmSans from "../../../../../assets/fonts/DMSans.ttf" with { type: "file" };
import { HEADERS, TOKENS } from "./connector-http";
import { readPendingOAuthClients } from "./oauth-handoff";
import type { Stored } from "./oauth-store";
import { readOAuthState as read, SCOPE } from "./oauth-store";

/** Where a client may be sent back: ChatGPT's and Claude's callbacks, and a desktop app's loopback. */
const REDIRECTS = [
  /^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/,
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/,
  /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/-]*$/,
];
/** Who may name itself by a client ID metadata document: ChatGPT and Claude. */
const DOCUMENT_HOSTS = new Set(["chatgpt.com", "claude.ai", "claude.com"]);
const LOOPBACK_PORT = /^(http:\/\/(?:localhost|127\.0\.0\.1)):\d+\//;
/** How big a client's metadata document may be. */
const DOC_BYTES = 64 * 1024;

export const isAllowedRedirect = (uri: string) =>
  REDIRECTS.some((r) => r.test(uri));

/** Whether an app may be sent back to `uri`: one of its addresses, or a loopback one it named without a port, on any port. */
export const returnsToRedirect = (redirects: string[], uri: string) =>
  redirects.includes(uri) ||
  redirects.includes(uri.replace(LOOPBACK_PORT, "$1/"));

const parsedJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

type OAuthClient = Stored["clients"][string];

/**
 * A client: one paired before, one registered and not paired yet (`pending`), or
 * one that names itself by a metadata document on ChatGPT's or Claude's hosts (fetched with no redirect followed).
 */
export async function readOauthClient(
  id: string,
  {
    fetchDoc,
    now,
    pending,
    pendingPath,
  }: {
    fetchDoc: typeof fetch;
    now: number;
    pending: Map<string, OAuthClient>;
    pendingPath: string;
  }
): Promise<OAuthClient | null> {
  const known =
    read().clients[id] ??
    pending.get(id) ??
    readPendingOAuthClients(now, pendingPath)[id];
  if (known) {
    return known;
  }
  const url = URL.canParse(id) ? new URL(id) : null;
  if (!(url && url.protocol === "https:" && DOCUMENT_HOSTS.has(url.host))) {
    return null;
  }
  const res = await fetchDoc(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const body = res?.ok === true ? await res.text() : "";
  const doc = z
    .object({
      client_id: z.literal(id),
      client_name: z.string().max(100).default(url.host),
      redirect_uris: z.array(z.string()),
    })
    .safeParse(body && body.length <= DOC_BYTES ? parsedJson(body) : null);
  if (!(doc.success && doc.data.redirect_uris.every(isAllowedRedirect))) {
    return null;
  }
  return { name: doc.data.client_name, redirects: doc.data.redirect_uris };
}

export const Authorize = z.object({
  client_id: z.string(),
  code_challenge: z.string().min(43),
  code_challenge_method: z.literal("S256"),
  macAppProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  phoneProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  redirect_uri: z.string(),
  resource: z.string(),
  response_type: z.literal("code"),
  satelliteProof: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  scope: z.string().default(SCOPE),
  state: z.string().optional(),
});

/** Life's bundled DM Sans font, served directly from `/auth/DMSans.ttf` so the pairing page loads nothing from Google. */
export const DM_SANS_FONT = readFileSync(dmSans);

/** The approval page's look, in Life's brand (its CSP takes no inline style and no external hosts). */
export const OAUTH_PAGE_CSS = `@font-face{font-family:"DM Sans";font-weight:200 800;font-display:swap;src:url("/auth/DMSans.ttf") format("truetype");}
${TOKENS}
*{box-sizing:border-box}body{font:16px/1.5 var(--sans);max-width:25rem;margin:2.5rem auto;padding:0 18px 2rem;background:var(--bg);color:var(--fg)}h1{font:600 28px/1.15 "DM Sans",var(--sans);letter-spacing:-.025em;margin:0 0 .35rem;text-align:center}.sub{color:var(--muted);text-align:center;margin:0 0 1.4rem}.sec{font:600 13.5px/1.3 var(--sans);color:var(--muted);margin:1.35rem 0 .55rem}.can{margin:0 0 .9rem}.can b{display:block;font-size:15.5px;font-weight:600}.can span{display:block;color:var(--muted);font-size:14.5px;line-height:1.4}.only{margin:0 0 .9rem;font-size:15px;line-height:1.45}form{display:grid;gap:.75rem;margin-top:.4rem}input[name=pairing]{font:600 1.35rem var(--font-mono);letter-spacing:.28em;text-align:center;text-transform:uppercase;width:100%;padding:12px 14px;color:inherit;background:var(--card);border:0;border-radius:14px}button{font:600 16px var(--sans);width:100%;min-height:50px;padding:12px 22px;border-radius:99px;border:0;background:var(--fg);color:var(--on);cursor:pointer}.bad{color:var(--flag);margin:0;font-size:14.5px}.back{color:var(--muted);text-align:center;font-size:13.5px;margin:1rem 0 0}.host{font-family:var(--font-mono);font-size:.9em}`;

const page = (body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect an app · Life</title><link rel="stylesheet" href="/auth/page.css"><body>${body}</body>`,
    { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } }
  );

/** Summary of what a connected assistant can do and what stays in the Life app, rendered on `/auth/oauth2/authorize`. */
export interface AssistantPowersSummary {
  groups: readonly { detail: string; title: string }[];
  onlyYou: string;
}

export const DEFAULT_ASSISTANT_POWERS: AssistantPowersSummary = {
  groups: [
    {
      detail: "Chats, mail, recordings, notes, people, places and payments.",
      title: "Read your memory",
    },
    {
      detail: "Facts, to-dos, calendar events Life added, and settings.",
      title: "Change things",
    },
    {
      detail:
        "Run your agents and answer Life’s cards. Answering a card can send its message.",
      title: "Act for you",
    },
  ],
  onlyYou:
    "Delete memories, turn plugins on, approve plugins, widen plugin chats, control your screen, or unlock your computer.",
};

export function approvalPage(
  client: Stored["clients"][string],
  data: z.infer<typeof Authorize>,
  isRetry: boolean,
  powers: AssistantPowersSummary
) {
  const hidden = Object.entries(data)
    .map(
      ([k, v]) =>
        `<input type="hidden" name="${Bun.escapeHTML(k)}" value="${Bun.escapeHTML(v)}">`
    )
    .join("");
  const back = new URL(data.redirect_uri).host;
  const appName = Bun.escapeHTML(client.name);
  const canItems = powers.groups
    .map(
      (g) =>
        `<div class="can"><b>${Bun.escapeHTML(g.title)}</b><span>${Bun.escapeHTML(g.detail)}</span></div>`
    )
    .join("");
  return page(
    `<h1>Connect ${appName} to Life?</h1><p class="sub">Connect only if you started this.</p><div class="sec">${appName} can</div>${canItems}<div class="sec">Only you can, in the Life app</div><p class="only">${Bun.escapeHTML(powers.onlyYou)}</p><div class="sec">Code from Life, in Connected apps</div><form method="post">${hidden}<input name="pairing" autocomplete="one-time-code" maxlength="12" placeholder="ABC123" autofocus>${isRetry ? '<p class="bad">That code did not match, or it expired.</p>' : ""}<button>Connect</button></form><p class="back">You go back to <span class="host">${Bun.escapeHTML(back)}</span></p>`
  );
}
