import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

interface Settings {
  includeRead: boolean;
  maxItems: number;
  repo?: string;
}

interface RawNotification {
  id?: unknown;
  reason?: unknown;
  repository?: { full_name?: unknown };
  subject?: { title?: unknown; type?: unknown };
  unread?: unknown;
  updated_at?: unknown;
}

interface RawPullRequest {
  draft?: unknown;
  html_url?: unknown;
  number?: unknown;
  title?: unknown;
  updated_at?: unknown;
  user?: { login?: unknown };
}

interface RpcRequest {
  id?: number | string | null;
  method?: unknown;
  params?: unknown;
}

const PLUGIN_ID = "github-example";
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GH_FALLBACKS = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"] as const;
const GH_TIMEOUT_MS = 8000;

let settings: Settings = { includeRead: false, maxItems: 20 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const clampLimit = (value: unknown, fallback: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.min(100, Math.trunc(value)));
};

function resolveGh(): string {
  const fromPath = Bun.which("gh");
  if (fromPath !== null) {
    return fromPath;
  }
  for (const candidate of GH_FALLBACKS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    "gh CLI not found in PATH, /opt/homebrew/bin/gh, or /usr/local/bin/gh"
  );
}

function ghApi(endpoint: string, extraArgs: readonly string[] = []): unknown {
  const proc = Bun.spawnSync([resolveGh(), "api", endpoint, ...extraArgs], {
    stderr: "pipe",
    stdout: "pipe",
    timeout: GH_TIMEOUT_MS,
  });
  if (proc.exitCode !== 0) {
    const detail = proc.stderr.toString("utf8").trim();
    throw new Error(
      detail.length > 0
        ? `gh api ${endpoint} failed: ${detail}`
        : `gh api ${endpoint} exited with code ${String(proc.exitCode)}`
    );
  }
  return JSON.parse(proc.stdout.toString("utf8")) as unknown;
}

function assertRepo(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 200 || !REPO_RE.test(raw)) {
    throw new Error(
      'Invalid repo: expected "owner/repo" (or configure plugin.github-example.repo).'
    );
  }
  const [owner, name] = raw.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw new Error(
      'Invalid repo: expected "owner/repo" (or configure plugin.github-example.repo).'
    );
  }
  return raw;
}

function notificationsEndpoint(limit: number): string {
  const all = settings.includeRead ? "&all=true" : "";
  return `notifications?per_page=${limit}${all}`;
}

function fetchNotifications(limit: number): RawNotification[] {
  const raw = ghApi(notificationsEndpoint(limit));
  if (!Array.isArray(raw)) {
    throw new TypeError("gh api notifications did not return an array");
  }
  return raw.filter((item): item is RawNotification => isRecord(item));
}

function handleInitialize(params: unknown) {
  const rawSettings =
    isRecord(params) && isRecord(params.settings) ? params.settings : {};
  const repo =
    typeof rawSettings.repo === "string" && rawSettings.repo.trim().length > 0
      ? rawSettings.repo.trim()
      : undefined;
  settings = {
    includeRead: rawSettings.includeRead === true,
    maxItems: clampLimit(rawSettings.maxItems, 20),
    ...(repo === undefined ? {} : { repo }),
  };

  return {
    actions: [
      {
        description:
          "Draft a comment on a GitHub issue or pull request for owner approval (never posts directly).",
        input: {
          body: { description: "Markdown comment body.", type: "string" },
          issueNumber: {
            description: "Issue or pull request number.",
            type: "number",
          },
          repo: {
            description: "Target repository as owner/repo.",
            type: "string",
          },
        },
        name: "comment_issue",
      },
    ],
    id: PLUGIN_ID,
    name: "GitHub",
    source: {
      appearance: {
        accent: "#24292F",
        symbol: "chevron.left.forwardslash.chevron.right",
      },
      integration: {
        privacy:
          "Reads GitHub notifications and pull requests from api.github.com via gh; remove the plugin to stop.",
        requirements: [],
        value: {
          answer: "GitHub notifications and open pull requests",
          ask: "What happened on GitHub?",
        },
      },
      kind: "mail",
      label: "GitHub",
    },
    tools: [
      {
        description: "List GitHub notifications via gh api.",
        input: {
          limit: {
            description:
              "Max notifications to return (default: plugin.github-example.maxItems).",
            optional: true,
            type: "number",
          },
        },
        name: "notifications",
      },
      {
        description: "List open pull requests for a repository via gh api.",
        input: {
          repo: {
            description:
              "Repository as owner/repo (defaults to plugin.github-example.repo).",
            optional: true,
            type: "string",
          },
        },
        name: "open_prs",
      },
    ],
  };
}

function handleSourceSync() {
  const events = fetchNotifications(settings.maxItems).flatMap((n) => {
    if (
      (typeof n.id !== "string" && typeof n.id !== "number") ||
      typeof n.updated_at !== "string" ||
      n.updated_at.length === 0
    ) {
      return [];
    }
    const repo = str(n.repository?.full_name, "github");
    const title = str(n.subject?.title, "(no title)");
    const type = str(n.subject?.type, "Notification");
    const reason = str(n.reason);
    return [
      {
        at: n.updated_at,
        chat: repo,
        chatName: repo,
        fromMe: false,
        id: String(n.id),
        sender: repo,
        source: PLUGIN_ID,
        text: reason ? `[${type}] ${title} (${reason})` : `[${type}] ${title}`,
      },
    ];
  });
  return { events };
}

function handleToolsCall(params: unknown) {
  if (!isRecord(params) || typeof params.name !== "string") {
    throw new Error("tools.call requires a tool name");
  }
  const args = isRecord(params.args) ? params.args : {};

  if (params.name === "notifications") {
    const limit = clampLimit(args.limit, settings.maxItems);
    return fetchNotifications(limit).map((n) => ({
      id:
        typeof n.id === "string" || typeof n.id === "number"
          ? String(n.id)
          : "",
      reason: str(n.reason),
      repo: str(n.repository?.full_name),
      title: str(n.subject?.title),
      type: str(n.subject?.type),
      unread: n.unread === true,
      updatedAt: str(n.updated_at),
    }));
  }

  if (params.name === "open_prs") {
    const repo = assertRepo(args.repo ?? settings.repo);
    const raw = ghApi(
      `repos/${repo}/pulls?state=open&per_page=${settings.maxItems}`
    );
    if (!Array.isArray(raw)) {
      throw new TypeError("gh api pulls did not return an array");
    }
    return raw
      .filter((item): item is RawPullRequest => isRecord(item))
      .map((pr) => ({
        author: str(pr.user?.login),
        draft: pr.draft === true,
        number: typeof pr.number === "number" ? pr.number : 0,
        title: str(pr.title),
        updatedAt: str(pr.updated_at),
        url: str(pr.html_url),
      }));
  }

  throw Object.assign(new Error(`Unknown tool "${params.name}"`), {
    rpcCode: -32_601,
  });
}

function handleActionsPropose(params: unknown) {
  if (!isRecord(params) || typeof params.name !== "string") {
    throw new Error("actions.propose requires an action name");
  }
  const args = isRecord(params.args) ? params.args : {};

  if (params.name === "comment_issue") {
    const repo = assertRepo(args.repo);
    const { issueNumber } = args;
    if (
      typeof issueNumber !== "number" ||
      !Number.isInteger(issueNumber) ||
      issueNumber < 1
    ) {
      throw new Error("issueNumber must be a positive integer");
    }
    const body = typeof args.body === "string" ? args.body.trim() : "";
    if (body.length === 0) {
      throw new Error("body must be a non-empty string");
    }
    const target = `${repo}#${issueNumber}`;
    return {
      confirmLabel: "Post comment",
      details: body.slice(0, 2000),
      payload: { body, issueNumber, repo },
      summary: `Comment on ${target}`,
      title: `Comment on ${target}`.slice(0, 120),
    };
  }

  throw Object.assign(new Error(`Unknown action "${params.name}"`), {
    rpcCode: -32_601,
  });
}

function handleActionsExecute(params: unknown) {
  if (!isRecord(params) || typeof params.name !== "string") {
    throw new Error("actions.execute requires an action name");
  }
  const payload = isRecord(params.payload) ? params.payload : {};

  if (params.name === "comment_issue") {
    const repo = assertRepo(payload.repo);
    const { issueNumber } = payload;
    if (
      typeof issueNumber !== "number" ||
      !Number.isInteger(issueNumber) ||
      issueNumber < 1
    ) {
      throw new Error("issueNumber must be a positive integer");
    }
    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (body.length === 0) {
      throw new Error("body must be a non-empty string");
    }
    return ghApi(`repos/${repo}/issues/${issueNumber}/comments`, [
      "-f",
      `body=${body}`,
    ]);
  }

  throw Object.assign(new Error(`Unknown action "${params.name}"`), {
    rpcCode: -32_601,
  });
}

function writeJson(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function dispatch(req: RpcRequest): unknown {
  switch (req.method) {
    case "initialize": {
      return handleInitialize(req.params);
    }
    case "source.sync": {
      return handleSourceSync();
    }
    case "tools.call": {
      return handleToolsCall(req.params);
    }
    case "actions.propose": {
      return handleActionsPropose(req.params);
    }
    case "actions.execute": {
      return handleActionsExecute(req.params);
    }
    default: {
      throw Object.assign(
        new Error(`Method not found: ${String(req.method)}`),
        { rpcCode: -32_601 }
      );
    }
  }
}

const rl = createInterface({
  crlfDelay: Number.POSITIVE_INFINITY,
  input: process.stdin,
});

rl.on("line", (line) => {
  if (line.trim().length === 0) {
    return;
  }
  let req: RpcRequest;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) {
      return;
    }
    req = parsed;
  } catch {
    return;
  }
  if (req.id === undefined) {
    return;
  }
  try {
    writeJson({ id: req.id, jsonrpc: "2.0", result: dispatch(req) });
  } catch (error) {
    const rpcCode =
      isRecord(error) && typeof error.rpcCode === "number"
        ? error.rpcCode
        : -32_000;
    const message = error instanceof Error ? error.message : String(error);
    writeJson({
      error: { code: rpcCode, message },
      id: req.id,
      jsonrpc: "2.0",
    });
  }
});
