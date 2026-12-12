import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AGENT_ACTS_ENV } from "../../../core/agent-acts";
import { clock, DAY } from "../../../core/clock";
import { readLinePage } from "../../../core/file-lines";
import { writeWhole } from "../../../core/files";
import { AGENT_ACTS, LIFE_CODE_DIR, PI_DIR } from "../../../core/paths";
import { CLAUDE_HOME, HOME, isOwnLife } from "../../../core/platform";
import { exec } from "../../../core/proc";
import { SECRETS, writeSecret } from "../../../core/secret";
import { piExchangesOf } from "../../../core/session-exchanges";
import { settings } from "../../../core/settings";
import {
  readOpenSessionRecords,
  TERMINAL_ENTRYPOINT,
  TERMINAL_SESSIONS,
} from "../../../host/agents/open-session-records";
import type { RouteSpeed } from "../../../models/runtime-auth";
import { MAX_TOKENS, piRouteOf, routingOf } from "../../../models/runtime-auth";
import { WEB_SEARCH_CHAIN } from "../../../web-search/backend";
import { connectorReadsOf, isSecondLifeReading } from "../connector-reads";
import type { Agent, Runtime } from "../contract";
import { agentWindowOf, READS_SERVER, SILENT_MODEL_MS } from "../contract";
import type { SessionState } from "../host-sessions";
import {
  GATED_KEYS,
  isRunByAnother,
  loginEnvLess,
  readSendFacts,
} from "../host-sessions";
import { providerPause } from "../provider-pause";
import { RECORDED_ROOTS } from "../recorded-roots";
import { LAUNCH_WITHIN_MS, sessionRuntime } from "../session-runtime";
import type { ClaudeHookGroup } from "./claude-hooks";
import type { PiRow } from "./pi-connection";
import { piOpenOf, readPiSpentSince } from "./pi-connection";
import type { PiProvider } from "./pi-extension";
import { PI_EXTENSION_ENV, PI_PROVIDER } from "./pi-extension";
import { closeDanglingCalls } from "./pi-session-repair";
import type { PiTerminalLaunch } from "./pi-terminal";

/** The session file of `ref` under `sessions`, if pi wrote one (`<time>_<ref>.jsonl`). */
const piSessionFileOf = (sessions: string, ref: string): string | undefined => {
  try {
    const name = new Bun.Glob(`*_${ref}.jsonl`).scanSync(sessions).next().value;
    return name ? join(sessions, name) : undefined;
  } catch {
    // no sessions folder yet
  }
  return undefined;
};

// The pi runtime (the owner's decisions of 22 Nov 2026, `docs/plans/pi-runtime.md`): the pinned pi
// (`@earendil-works/pi-coding-agent`), run by the helper as bun, in its RPC mode (JSONL on stdio), one process per
// turn, with Life's extension (`pi-extension.ts`: the send guard inside pi, the agent tool server, Life's provider). Its sessions are
// pi's JSONL files under the agent service's own folder, its settings an agent folder of Life's: nothing is written into `~/.pi`.
// The model is the memory's OpenRouter route on its hosts that keep nothing (`piRouteOf`), with Life's key. An agent of
// his own Life gets his login environment less the OpenRouter key, his context files, his skills, his global Claude
// instructions (imports followed) as the agent folder's `AGENTS.md`, his Claude hooks and the web tools; a second
// Life's gets none of them and no built-in tool: its agent tool server alone (a frozen copy's, also the connector's reads of that copy).

/** pi's command line, as the app bundles it (`scripts/packaging/helper.ts`). */
export const PI_CLI = join(
  LIFE_CODE_DIR,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js"
);
/** One of Life's files run beside pi: bundled under the app's resources (`scripts/packaging/helper.ts`), the source in a checkout. */
const besidePi = (name: string) =>
  ["js", "ts"]
    .map((e) =>
      join(
        LIFE_CODE_DIR,
        "apps",
        "server",
        "src",
        "agent-service",
        "runtimes",
        "pi",
        `${name}.${e}`
      )
    )
    .find(existsSync);
/** Life's pi extension. */
const PI_EXTENSION = besidePi("pi-extension");
/** Life's Terminal launcher (`pi-terminal.ts`). */
const PI_TERMINAL = besidePi("pi-terminal");
/** How long the Mac has to say pi runs in Terminal (the launcher's record) before the open counts as failed. */
const TERMINAL_WITHIN_MS = 10_000;

/** `w` single-quoted for `sh`, as one word. */
const shellQuoted = (w: string) => `'${w.replaceAll("'", "'\\''")}'`;

/**
 * Opens pi's own interface on a session in a new Terminal window on his Mac (`continueOnMac`): the launch (with Life's
 * part of the environment, a secret) goes to a file only he reads, which the launcher deletes as it reads it; a
 * `.command` file in `dir` runs the launcher, which Terminal opens with no automation permission. Answers once the
 * launcher's record says pi runs; past `TERMINAL_WITHIN_MS`, the launch file is deleted and it throws.
 */
async function openInTerminal(launch: PiTerminalLaunch, dir: string) {
  if (!PI_TERMINAL) {
    throw new Error("Life's Terminal launcher is missing");
  }
  writeSecret("piTerminalLaunch", JSON.stringify(launch));
  const script = join(dir, "continue-on-mac.command");
  const words = [process.execPath, PI_TERMINAL, SECRETS.piTerminalLaunch];
  writeFileSync(
    script,
    `#!/bin/sh\nexec env BUN_BE_BUN=1 ${words.map(shellQuoted).join(" ")}\n`,
    { mode: 0o700 }
  );
  const opened = await exec(["open", "-a", "Terminal", script]);
  for (
    let waited = 0;
    opened.code === 0 && waited < TERMINAL_WITHIN_MS;
    waited += 250
  ) {
    if (readOpenSessionRecords([launch.records]).has(launch.ref)) {
      return;
    }
    // biome-ignore lint/performance/noAwaitInLoops: waits for the Mac's word
    await Bun.sleep(250);
  }
  rmSync(SECRETS.piTerminalLaunch, { force: true });
  throw new Error("No answer from your Mac");
}
/** The key pi's provider takes: Life's own, from its environment. */
const KEY = "OPENROUTER_API_KEY";

/**
 * What a turn that answers him thinks at on the agents' one model (the main session's ask; the delivery gate's call):
 * lower than a background turn's (`piRouteOf().effort`), so his answer comes fast (the v4 plan, bundle C).
 */
const ASK_EFFORT = "low";

/** The agent service's word for pi's one model (the phone's choice, `RuntimeName.models`): the provider's model, whatever its id. */
const PI_MODEL_WORD = "flash";

/** Where pi keeps the agent service's sessions and settings, the provider it asks (`fastProvider` for interactive sessions, `provider` for background), and the effort an agent naming none thinks at (`askEffort` when it answers him). */
export interface PiPlace {
  askEffort?: string;
  /** His Claude folder: his instructions and hooks, for his own Life. */
  claude: string;
  dir: string;
  effort?: string;
  /** Provider for `routeSpeed === "fast"` sessions (optional in tests, which fall back to `provider`). */
  fastProvider?: PiProvider;
  provider: PiProvider;
}

/** The longest answer a model of `window` tokens may give: a quarter of a small window (below 64k), else half, never past `MAX_TOKENS` (Nod's `modelContext`). */
export const outputTokensOf = (window: number) =>
  Math.min(MAX_TOKENS, Math.floor(window / (window < 65_536 ? 4 : 2)));

/** The provider every pi agent asks: the memory's OpenRouter route (`cheap` for background, `fast` for interactive), its hosts as Life's routing on every request. */
export function lifeProviderOf(speed: RouteSpeed = "cheap"): PiProvider {
  const route = piRouteOf(speed);
  const window = agentWindowOf(route.contextTokens);
  return {
    api: "openai-completions",
    baseUrl: route.baseUrl,
    models: [
      {
        compat: { openRouterRouting: routingOf(route.hosts) },
        // OpenRouter sends each call's cost; pi's own count is left at none.
        contextWindow: window,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
        id: route.model,
        input: ["text", "image"],
        maxTokens: outputTokensOf(window),
        name: route.model,
        reasoning: true,
      },
    ],
  };
}

/** Refuses pi's `model` unless it asks its router for hosts that keep nothing (`routingOf`'s `zdr`, `data_collection: deny`): no pi run starts without it (#2065). */
function refuseKeepingData(model: NonNullable<PiProvider["models"]>[number]) {
  const compat = "compat" in model ? model.compat : undefined;
  const routing = (
    compat && "openRouterRouting" in compat ? compat.openRouterRouting : {}
  ) as { data_collection?: string; zdr?: boolean } | undefined;
  if (!(routing?.zdr === true && routing.data_collection === "deny")) {
    throw new Error(
      "pi asks only hosts that keep nothing: its route must carry zdr and deny data collection"
    );
  }
}

/** pi's defaults (`compaction.md`): its reserve, and the recent tokens a compaction keeps whole. */
const PI_RESERVE_TOKENS = 16_384;
const PI_KEEP_RECENT_TOKENS = 20_000;

/** pi's reserve on a model of `window` tokens: its own, or half a small window (below about 32k). */
const reserveOf = (window: number) =>
  Math.min(PI_RESERVE_TOKENS, Math.floor(window / 2));

/**
 * pi's compaction on an agent's window of `window` tokens (`agentWindowOf`): one point, the window less its reserve,
 * which pi checks inside a turn and at its end (the owner's word of 4 Dec 2026, his 300k, replacing his 400k of 22 Nov);
 * an eighth of the window kept whole, never pi's 20k, which would leave nothing to summarize (as Nod's `modelContext`).
 */
export const compactionOf = (window: number) => ({
  keepRecentTokens: Math.min(PI_KEEP_RECENT_TOKENS, Math.floor(window / 8)),
  reserveTokens: reserveOf(window),
});

/** The settings of Life's agent folder for pi, written whole at each spawn: `window` is the model's context, if known. */
const settingsOf = (
  claude: string | undefined,
  window: number | undefined
) => ({
  ...(window ? { compaction: compactionOf(window) } : {}),
  // A repo's own `.pi` never loads (the extension refuses it too): it could rewrite a request.
  defaultProjectTrust: "never",
  extensions: [
    "-builtin:codemode",
    "-builtin:tool-search",
    "-builtin:llama.cpp",
  ],
  httpIdleTimeoutMs: SILENT_MODEL_MS,
  quietStartup: true,
  // His skills where Claude Code reads them, beside `~/.agents/skills`, which pi reads itself.
  skills: claude ? [join(claude, "skills")] : [],
});

/** A file's text, or none when it is not there. */
const readTextIfThere = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // not there: none
  }
  return undefined;
};

/** How deep `@` imports are followed, as Claude Code follows them. */
const IMPORT_DEPTH = 5;
/** A line that is an `@` import: the path it names. */
const IMPORT_LINE = /^@(\S+)$/;

/** `file`'s text, each line that is an `@` import replaced by the file it names (from `file`'s folder, `~/` from home). */
function readWithImports(file: string, depth: number): string | undefined {
  return readTextIfThere(file)
    ?.split("\n")
    .map((l) => {
      const at = IMPORT_LINE.exec(l.trim())?.[1];
      if (!at || depth === 0) {
        return l;
      }
      const path = at.startsWith("~/")
        ? join(HOME, at.slice(2))
        : resolve(dirname(file), at);
      return readWithImports(path, depth - 1) ?? l;
    })
    .join("\n");
}

/** His global instructions as Claude Code reads them (`<claude>/CLAUDE.md`, imports followed): pi follows no import. */
export const readClaudeInstructions = (claude: string) =>
  readWithImports(join(claude, "CLAUDE.md"), IMPORT_DEPTH);

/** His Claude `PreToolUse` hooks (`<claude>/settings.json`), for the extension to run on each shell call. */
export const readClaudeHooks = (claude: string): ClaudeHookGroup[] => {
  try {
    return (
      JSON.parse(readTextIfThere(join(claude, "settings.json")) ?? "{}").hooks
        ?.PreToolUse ?? []
    );
  } catch {
    return [];
  }
};

/** His Claude hooks for agent `a`: never the main session's (`readClaudeHooks`). */
const ownHooksOf = (a: Agent, claude: string) =>
  a.isMainSession ? [] : readClaudeHooks(claude);

/** CLI flags isolating pi's tools, skills and context files for the main session and for a second Life's agents. */
export function isolationFlagsOf(
  isOwn: boolean,
  isMainSession?: boolean,
  canSearch?: boolean
): string[] {
  if (!isOwn) {
    // Its agent tool server's and its reads' tools alone: no built-in tool, no extension tool (`web_fetch`, `subagent`).
    return [
      "--no-context-files",
      "--no-skills",
      "--tools",
      [
        "mcp__desk__*",
        ...(isSecondLifeReading() ? [`mcp__${READS_SERVER}__*`] : []),
      ].join(","),
    ];
  }
  if (isMainSession) {
    // The main session: Life's agent tool server and reads plus bash, read and the web (a public fact he asks, his word of 8 Dec
    // 2026), none of his skills, hooks or CLAUDE.md (`MAIN_SESSION_TOOLS`). `web_search` whenever an order is set: the
    // extension registers it on the same value (`LIFE_PI_SEARCH`), never on keys only pi's environment holds.
    return [
      "--no-context-files",
      "--no-skills",
      "--tools",
      `bash,read,web_fetch,${canSearch ? "web_search," : ""}mcp__desk__*,mcp__${READS_SERVER}__*`,
    ];
  }
  return [];
}

/** The folder of pi session `ref`'s own config (`PI_CODING_AGENT_DIR`): its settings, instructions and kept results, no other session's. */
export const sessionConfigOf = (dir: string, ref: string) =>
  join(dir, "session-config", ref);

/**
 * Writes session `ref`'s config folder (`sessionConfigOf`) before each of its runs: `settings.json` (its compaction by
 * its own model's window) and, but for the main session (`--no-context-files`), `AGENTS.md`. One folder per session:
 * two runs at once never read each other's settings. A folder no run wrote for a day is swept (its kept results are
 * a day's at most, `pruneResults`); a session resumed later writes its folder again.
 */
function writeSessionConfig(
  dir: string,
  ref: string,
  claude: string,
  isOwn: boolean,
  isMainSession: boolean | undefined,
  window: number | undefined
) {
  const parent = join(dir, "session-config");
  for (const old of existsSync(parent) ? readdirSync(parent) : []) {
    const written = statSync(join(parent, old, "settings.json"), {
      throwIfNoEntry: false,
    });
    if (old !== ref && clock().getTime() - (written?.mtimeMs ?? 0) > DAY) {
      rmSync(join(parent, old), { force: true, recursive: true });
    }
  }
  const folder = sessionConfigOf(dir, ref);
  mkdirSync(folder, { recursive: true });
  writeWhole(
    join(folder, "settings.json"),
    JSON.stringify(settingsOf(isOwn ? claude : undefined, window))
  );
  const instructions =
    isOwn && !isMainSession ? readClaudeInstructions(claude) : undefined;
  if (instructions) {
    writeWhole(join(folder, "AGENTS.md"), instructions);
  } else {
    rmSync(join(folder, "AGENTS.md"), { force: true });
  }
  return folder;
}

/**
 * pi's row for his own Life, or a second Life's (`isOwn` false: no login environment, context file, skill or built-in
 * tool). `place` is where its sessions and settings live and the provider it asks (a test passes its own).
 */
export function piRowOf(
  isOwn = isOwnLife(),
  place: PiPlace = {
    askEffort: ASK_EFFORT,
    claude: CLAUDE_HOME,
    dir: PI_DIR,
    effort: piRouteOf().effort,
    fastProvider: lifeProviderOf("fast"),
    provider: lifeProviderOf("cheap"),
  }
): PiRow {
  const sessions = join(place.dir, "sessions");
  const providerFor = (a: Agent) =>
    a.routeSpeed === "fast" && place.fastProvider
      ? place.fastProvider
      : place.provider;
  /** What agent `a`'s run on session `ref` needs (the session file to resume, its provider, model and effort), or why it can't run. */
  const runOf = (a: Agent, ref: string, isNew: boolean, isAsk = false) => {
    const provider = providerFor(a);
    const [model] = provider.models ?? [];
    if (!(PI_EXTENSION && model)) {
      throw new Error("Life's pi extension or its model is missing");
    }
    refuseKeepingData(model);
    if (a.model && a.model !== PI_MODEL_WORD) {
      throw new Error(
        `pi runs its one model (${PI_MODEL_WORD}), not ${a.model}`
      );
    }
    const file = isNew ? undefined : piSessionFileOf(sessions, ref);
    if (!(isNew || file !== undefined)) {
      throw new Error(`pi has no session ${ref}`);
    }
    if (file !== undefined) {
      closeDanglingCalls(file);
    }
    return {
      effort: a.effort ?? (isAsk ? place.askEffort : place.effort),
      extension: PI_EXTENSION,
      file,
      id: model.id,
      provider,
      window: "contextWindow" in model ? model.contextWindow : undefined,
    };
  };
  return {
    block: () =>
      Promise.resolve(
        [
          [!existsSync(PI_CLI), "pi is missing"],
          [!PI_EXTENSION, "Life's pi extension is missing"],
          [!process.env[KEY], `pi needs ${KEY}`],
        ].find(([isMissing]) => isMissing)?.[1] as string | undefined
      ),
    canCompact: true,
    continueOnMac: isOwn
      ? async (a, ref) => {
          const run = runOfMode(a, ref, false, false);
          // Not a record (`.json`): the launcher reads it into its record and removes it at its end.
          const status = join(TERMINAL_SESSIONS, `${ref}.status`);
          const launch: PiTerminalLaunch = {
            command: run.command,
            drop: [KEY, ...GATED_KEYS],
            entrypoint: TERMINAL_ENTRYPOINT,
            env: { ...run.env, [PI_EXTENSION_ENV.status]: status },
            file: run.file ?? "",
            folder: a.folder,
            records: TERMINAL_SESSIONS,
            ref,
            status,
          };
          await openInTerminal(launch, place.dir);
        }
      : undefined,
    // pi has no app to open: its session stays in pi's own file on the Mac.
    link: () => "",
    // biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
    async readExchanges(ref, page) {
      const file = piSessionFileOf(sessions, ref);
      return file === undefined ? [] : piExchangesOf(readLinePage(file, page));
    },
    async readSessionState(ref): Promise<SessionState> {
      // A pi on this session that the agent service does not drive (his terminal, an orphaned run): never a second one beside it.
      if (
        await isRunByAnother(["-f", "--", `--session(-id)?[= ][^ ]*${ref}`])
      ) {
        return "running";
      }
      return piSessionFileOf(sessions, ref) === undefined ? "gone" : "idle";
    },
    readSpentSince(ref, since) {
      const file = piSessionFileOf(sessions, ref);
      return file === undefined ? undefined : readPiSpentSince(file, since);
    },
    async spawn(a, ref, isNew, isAsk) {
      const run = runOfMode(a, ref, isNew, true, isAsk);
      return {
        command: run.command,
        env: { ...(isOwn ? await loginEnvLess([KEY]) : {}), ...run.env },
        inForceFile: run.inForceFile,
      };
    },
  };
  /**
   * The command of agent `a`'s pi on session `ref` and Life's part of its environment (his own Life's run adds his login
   * environment less the engine's key): the agent service's turn in pi's RPC mode (`isRpc`), else pi's own interface, in Terminal.
   */
  function runOfMode(
    a: Agent,
    ref: string,
    isNew: boolean,
    isRpc: boolean,
    isAsk = false
  ) {
    const { effort, extension, file, id, provider, window } = runOf(
      a,
      ref,
      isNew,
      isAsk
    );
    const agentDir = writeSessionConfig(
      place.dir,
      ref,
      place.claude,
      isOwn,
      a.isMainSession,
      window
    );
    const inForceFile = join(place.dir, "in-force", `${ref}.md`);
    const search = settings().desk?.webSearch ?? WEB_SEARCH_CHAIN;
    return {
      command: [
        process.execPath,
        PI_CLI,
        ...(isRpc ? ["--mode", "rpc"] : []),
        "--provider",
        PI_PROVIDER,
        "--model",
        id,
        "--session-dir",
        sessions,
        ...(file === undefined
          ? ["--session-id", ref, "--name", a.title]
          : ["--session", file]),
        ...(effort ? ["--thinking", effort] : []),
        "-e",
        extension,
        ...isolationFlagsOf(isOwn, a.isMainSession, search.length > 0),
      ],
      env: {
        BUN_BE_BUN: "1",
        // Each pi loads the extension fresh: jiti's file cache in the shared temporary folder is not shared by the
        // pi processes the agent service runs at once.
        JITI_FS_CACHE: "false",
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        PI_SKIP_VERSION_CHECK: "1",
        PI_TELEMETRY: "0",
        [PI_EXTENSION_ENV.agentToolKey]: a.agentToolConnection.key,
        [PI_EXTENSION_ENV.agentToolUrl]: a.agentToolConnection.url,
        [PI_EXTENSION_ENV.facts]: JSON.stringify(readSendFacts()),
        [PI_EXTENSION_ENV.inForce]: inForceFile,
        [PI_EXTENSION_ENV.roots]: JSON.stringify(RECORDED_ROOTS),
        // His own Life's agents read it, and a frozen copy's read that copy (`isSecondLifeReading`); a demo's, none.
        ...(isOwn || isSecondLifeReading()
          ? {
              [PI_EXTENSION_ENV.reads]: connectorReadsOf(a).url,
            }
          : {}),
        ...(isOwn
          ? {
              // His own Claude hooks: never the main session's (kept small and quick, like Claude's `settingSources: []`).
              [PI_EXTENSION_ENV.hooks]: JSON.stringify(
                ownHooksOf(a, place.claude)
              ),
              [PI_EXTENSION_ENV.own]: "1",
              [PI_EXTENSION_ENV.session]: ref,
              [AGENT_ACTS_ENV]: AGENT_ACTS,
              ...(a.isMainSession ? { [PI_EXTENSION_ENV.main]: "1" } : {}),
              [PI_EXTENSION_ENV.search]: JSON.stringify(search),
            }
          : {}),
        [PI_EXTENSION_ENV.key]: process.env[KEY] ?? "",
        [PI_EXTENSION_ENV.provider]: JSON.stringify(provider),
        ...(a.rules ? { [PI_EXTENSION_ENV.rules]: a.rules } : {}),
      },
      file,
      inForceFile,
      window,
    };
  }
}

/** pi as a runtime: the one runtime (`sessionRuntime`) over pi's RPC. */
export const piRuntime = (
  row: PiRow = piRowOf(),
  launchWithin = LAUNCH_WITHIN_MS,
  keepWarm?: number
): Runtime => {
  const pause = providerPause("pi");
  return {
    ...sessionRuntime(row, piOpenOf(row, launchWithin, pause), keepWarm),
    paused: pause.block,
  };
};
