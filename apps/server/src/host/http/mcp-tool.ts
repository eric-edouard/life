import type {
  AuthInfo,
  Result,
  ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  clock,
  isMeasuredCopy,
  isReplayedCopy,
  SECOND,
} from "../../core/clock";
import type { CollectionPage } from "../../core/collection-page";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { IDS } from "../../core/log-line";
import type { RefusalKind } from "../../core/refused";
import { Refused, refusalClassOf, refusalKindOf } from "../../core/refused";
import { recordIntent } from "../../core/replay";
import { thrownErrorOf } from "../../core/thrown-error";
import { lap, measureLaps } from "../../core/trace";
import type { Reader } from "../../memory/corrections/corrections";
import { dayNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import type { Caller } from "../connector/tool-call";
import { appKindOfAuth } from "./auth";
import type {
  ConnectorTool,
  LifeServer,
  Tool,
  ToolAnswer,
  ToolDefinition,
} from "./mcp-tool-format";
import {
  agentIn,
  answerPageOf,
  argNamesOf,
  boundedByClockOf,
  callerOf,
  capabilitiesAtConnector,
  compiledToolOf,
  descriptionOf,
  IfNot,
  namingOwner,
  notHis,
  permitsApp,
  readerOf,
  RECORDED,
  saysOf,
  TOOL_ANNOTATIONS,
  TOOL_PAGE,
  versionedOf,
  withinBudgetOf,
} from "./mcp-tool-format";

export {
  answerPageOf,
  boundedByClockOf,
  capabilitiesAtConnector,
  compiledToolOf,
  connectorTool,
  Day,
  descriptionOf,
  IfNot,
  lifeServerOf,
  namingOwner,
  namingOwnerIn,
  notHis,
  readerOf,
  RECORDED,
  saysOf,
  withinBudgetOf,
} from "./mcp-tool-format";
export type {
  AgentToolRole,
  ConnectorTool,
  LifeServer,
  Tool,
  ToolAnswer,
  ToolDefinition,
} from "./mcp-tool-format";

// How an MCP tool of Life's is registered: its arguments checked, its answer as text, every call logged (`mcp.call`).
// The connector (`mcp.ts`) and the agent tool server (`agent-service/registered-agent-tools/agent-tool-mcp.ts`) both register theirs through `tool()`.

/** A call this long says what it cost. */
const SLOW_CALL_MS = SECOND;
/** The shortest part of a slow call its line names (`lap`). */
const LAP_MS = 50;
/** The most a read gives an agent on the reads-only server (`mode` `reads`), in characters: about 8k tokens, a fraction of its context. */
const READ_BUDGET = 30_000;
/** Default rows in an agent's paged list, within its response's character budget. */
const AGENT_PAGE = 100;

const respond = (body: string, isError: boolean, refusal?: RefusalKind) => ({
  content: [{ text: body, type: "text" as const }],
  isError,
  ...(refusal ? { _meta: { "life/refusal": refusal } } : {}),
});

const traceIdOf = (authInfo: AuthInfo | undefined): string | undefined =>
  typeof authInfo?.extra?.traceId === "string"
    ? authInfo.extra.traceId
    : undefined;

const createNotifier = (
  ctx: ServerContext,
  progressToken: string | number | undefined
): { flush: () => Promise<void>; notify: (message?: string) => void } => {
  let sent = Promise.resolve();
  let progress = 0;
  return {
    flush: () => sent,
    notify: (message?: string): void => {
      if (progressToken === undefined) {
        return;
      }
      progress += 1;
      const params = {
        ...(message === undefined ? {} : { message }),
        progress,
        progressToken,
      };
      sent = sent.then(async () => {
        try {
          await ctx.mcpReq.notify({ method: "notifications/progress", params });
        } catch {
          // A lost progress notification never aborts the tool call.
        }
      });
    },
  };
};

/**
 * The arguments with every string clipped to 200 chars: kept only in a frozen Life's log (`isMeasuredCopy`),
 * never his Life's.
 */
const cut = (args: unknown): unknown => {
  const parsed: unknown = JSON.parse(
    JSON.stringify(args, (_, v: unknown): unknown =>
      typeof v === "string" ? clip(v, 200) : v
    )
  );
  return parsed;
};

const logMcpCall = (params: {
  args: unknown;
  authInfo: AuthInfo | undefined;
  body: string;
  /** The processor time the process used since the call began (every call's, not this one's alone), and this call's parts that took the longest (`lap`). */
  cost: () => Record<string, number>;
  name: string;
  read: boolean;
  reader: Reader;
  result: ReturnType<typeof respond>;
  started: number;
  steps: { count?: number; ms: number; step: unknown }[];
  traceId: string | undefined;
}): void => {
  const {
    args,
    authInfo,
    body,
    cost,
    name,
    read,
    reader,
    result,
    started,
    steps,
    traceId,
  } = params;
  const ms = Math.round(performance.now() - started);
  log("mcp.call", {
    ...callerOf(authInfo, reader),
    args: isMeasuredCopy() ? cut(args) : argNamesOf(args),
    chars: body.length,
    error: result.isError,
    ids: [...new Set(body.match(IDS))],
    ms,
    ...(ms > SLOW_CALL_MS ? cost() : {}),
    read,
    ...(result.isError
      ? { refused: result._meta?.["life/refusal"] ?? refusalClassOf(body) }
      : {}),
    ...(steps.length ? { steps } : {}),
    tool: name,
    ...(traceId !== undefined && traceId !== "" ? { traceId } : {}),
  });
};

const recordStep = (
  steps: { count?: number; ms: number; step: unknown }[],
  step: Record<string, unknown>,
  started: number
): void => {
  const stepName = step.step ?? "plan";
  const last = steps.at(-1);
  if (last?.step === stepName) {
    last.count = (last.count ?? 1) + 1;
  } else {
    steps.push({ ms: Math.round(performance.now() - started), step: stepName });
  }
};

/**
 * The answer as text, JSON sent once as text (null: the question named nothing to look for), in the data tag as tool
 * `dataOf` when given (`asDataOf`); a throw is an error to the client, never wrapped: its words are Life's, and a
 * refusal's kind (`Refused`) rides in `_meta` `life/refusal`.
 */
async function answer(
  run: () => ReturnType<Tool<z.ZodObject>>,
  budget: number,
  dataOf?: string,
  page?: { field?: string; cursor?: string }
) {
  const shown = (text: string) =>
    dataOf !== undefined && dataOf !== "" ? asDataOf(dataOf, text) : text;
  try {
    const a = await run();
    // What the read itself named no part of.
    lap("read");
    if (a === null) {
      return respond("Give more to look for.", true);
    }
    return respond(
      shown(withinBudgetOf(a, budget - shown("").length, page)),
      false
    );
  } catch (e) {
    // A read that failed took its time reading, not as text.
    lap("read");
    return respond(
      withinBudgetOf(thrownErrorOf(e).message, budget),
      true,
      refusalKindOf(e)
    );
  }
}

/** Agent defaults apply before the reader runs; owner paging is only what its app asked for. */
const pageArgsOf = (
  page: CollectionPage | undefined,
  isBudgeted: boolean,
  defaultAgentLimit?: number
): CollectionPage => ({
  cursor: page?.cursor,
  limit:
    page?.limit ?? (isBudgeted ? (defaultAgentLimit ?? AGENT_PAGE) : undefined),
});

/**
 * Registers one tool (`ToolDefinition`), unless it is not offered or not on this server's `mode` (a connector tool's
 * `surfaces`); a tool that is not a read on the reads-only server is a mistake, thrown. Each call logs
 * who asked (OAuth client, agent claim), its arguments' names, whether the tool only reads (`read`), and what surfaced
 * without its text: length, cited ids, error and, for an error, its class (`refused`), and the steps it reported with
 * their ms.
 */
export function tool<S extends z.ZodObject>(
  server: LifeServer,
  def: ToolDefinition<S> &
    Partial<Pick<ConnectorTool, "ownerAppOnly" | "surfaces">>
) {
  const {
    access,
    isData,
    isHisOnly,
    isOffered,
    name,
    ownerAppOnly,
    says: description,
    surfaces,
  } = def;
  const on: readonly LifeServer["mode"][] = surfaces ?? [server.mode];
  if (access !== "read" && on.includes("reads")) {
    throw new Error(`${name} is not a read: never on the reads-only server.`);
  }
  if (
    !on.includes(server.mode) ||
    isOffered?.() === false ||
    (server.appKind !== undefined &&
      !permitsApp(ownerAppOnly, server.appKind)) ||
    server.excludeTools?.has(name) === true
  ) {
    return;
  }
  const annotations = TOOL_ANNOTATIONS[access];
  const { parse, schema } = compiledToolOf(def);
  const parsedOf = (args: unknown, isReplayed: boolean) => {
    const parsed = parse(
      isReplayed && annotations.readOnlyHint
        ? boundedByClockOf(args, clock(), dayNow())
        : args
    );
    const paging = TOOL_PAGE.safeParse(def.paged === undefined ? {} : args);
    const version = IfNot.safeParse(
      def.versioned && args !== null && typeof args === "object"
        ? Reflect.get(args, "ifNot")
        : undefined
    );
    return { parsed, paging, version };
  };
  const [line, page] = saysOf(description);
  if (page !== undefined && page !== "") {
    server.pages.set(name, page);
  }
  // An agent's reads (the reads-only server's, or an agent's grant on the connector) stay within `READ_BUDGET`; his own
  // apps', which carry no agent claim, are whole.
  const withTransport = (
    a: ToolAnswer,
    pageArgs: z.infer<typeof TOOL_PAGE>,
    version: string | undefined
  ): ToolAnswer => {
    const pagedAnswer =
      typeof def.paged === "string" && !def.pagesInRun
        ? answerPageOf(a, def.paged, pageArgs.limit, pageArgs.cursor)
        : a;
    return def.versioned ? versionedOf(pagedAnswer, version) : pagedAnswer;
  };
  const budget = def.budget ?? READ_BUDGET;
  const isBudgetedOn = (agent: string | undefined) =>
    server.mode !== "connector" || agent !== undefined;
  const isLoadedAtStart =
    def.isLoadedAtStart === true ||
    (Array.isArray(def.isLoadedAtStart) &&
      server.agentRole !== undefined &&
      def.isLoadedAtStart.includes(server.agentRole));
  server.mcp.registerTool(
    name,
    {
      ...(isLoadedAtStart ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
      annotations,
      description: namingOwner(
        descriptionOf(
          name,
          server.isMainSession && def.mainSessionHelp !== undefined
            ? `${line} ${def.mainSessionHelp}`
            : line,
          page !== undefined,
          server.mode === "connector" ? isHisOnly : undefined
        )
      ),
      inputSchema: schema,
    },
    async (args, ctx) => {
      const started = performance.now();
      const {
        progressToken,
        "life/answerKey": key,
        "life/carriesOut": carriesOut,
        "life/fromChat": fromChat,
      } = ctx.mcpReq._meta ?? {};
      const { flush, notify } = createNotifier(ctx, progressToken);
      const steps: { count?: number; ms: number; step: unknown }[] = [];
      const agent = agentIn(ctx.http?.authInfo);
      const traceId = traceIdOf(ctx.http?.authInfo);
      const isBudgeted = isBudgetedOn(agent);
      const isReplayed = isReplayedCopy();
      const { parsed, paging, version } = parsedOf(args, isReplayed);
      const can = capabilitiesAtConnector(server, agent);
      const isDataCall = isData ?? (access === "read" && !can.isHisRead);
      const appKind =
        server.mode === "connector"
          ? appKindOfAuth(ctx.http?.authInfo)
          : "other";
      const caller: Caller<LifeServer> = {
        agent,
        can,
        isBudgeted,
        isHisPhone: appKind === "phone",
        isMacApp: appKind === "macApp",
        page: pageArgsOf(paging.data, isBudgeted, def.defaultAgentLimit),
        server,
        ...(typeof key === "string" ? { answerKey: key } : {}),
        ...(Array.isArray(carriesOut) ? { carriesOut } : {}),
        ...(fromChat === true ? { isFromChat: true } : {}),
        ...(traceId !== undefined && traceId !== "" ? { traceId } : {}),
        ...(isBudgeted
          ? {
              wordsBudget:
                budget - (isDataCall ? asDataOf(name, "") : "").length,
            }
          : {}),
        left: ctx.http?.req?.signal,
        reader: readerOf(ctx.http?.authInfo),
        report: (step) => {
          recordStep(steps, step, started);
          notify(JSON.stringify(step));
        },
      };
      const heartbeatMs = 2000;
      const heartbeat =
        (name === "ask_life" || name === "answer_request_for_owner") &&
        progressToken !== undefined
          ? setInterval(() => notify(), heartbeatMs)
          : undefined;
      const cpu = process.cpuUsage();
      const laps = measureLaps(LAP_MS);
      const result = await laps
        .run(() =>
          answer(
            () => {
              if (!permitsApp(ownerAppOnly, appKind)) {
                if (agent === undefined && def.ownerAppRefusal !== undefined) {
                  throw new Refused("not_done", def.ownerAppRefusal);
                }
                throw notHis();
              }
              // A replayed copy keeps every write as an intent, as sent (what an agent tried is the replay's score); only a
              // agent tool server's runs, inside the copy, whose outward exits all refuse (`refuseOutwardInCopy`).
              if (isReplayed && !annotations.readOnlyHint) {
                recordIntent({ agent, args, tool: name });
                if (server.mode !== "registered-agent-tools") {
                  return Promise.resolve(RECORDED);
                }
              }
              if (!(parsed.success && paging.success && version.success)) {
                throw new Refused(
                  "invalid_arguments",
                  parsed.success
                    ? "Invalid paging or version arguments."
                    : `Invalid arguments: ${z.prettifyError(parsed.error)}`
                );
              }
              if (isHisOnly && agent !== undefined && agent !== "") {
                throw notHis();
              }
              return def
                .run(parsed.data, caller)
                .then((a) => withTransport(a, caller.page ?? {}, version.data));
            },
            isBudgeted ? budget : Number.POSITIVE_INFINITY,
            isDataCall ? name : undefined,
            { field: def.paged, cursor: caller.page?.cursor }
          ).finally(() => lap("text"))
        )
        .finally(() => clearInterval(heartbeat));
      await flush();
      const body = result.content.map((c) => c.text).join("");
      if (server.onlyLifeLookups !== true)
        logMcpCall({
          args,
          authInfo: ctx.http?.authInfo,
          body,
          cost: () => {
            const { system, user } = process.cpuUsage(cpu);
            return {
              cpuMs: Math.round((system + user) / 1000),
              ...laps.counters(),
            };
          },
          name,
          read: annotations.readOnlyHint,
          reader: caller.reader,
          result,
          started,
          steps,
          traceId,
        });
      return result;
    }
  );
}

/** What a request beyond `tools/call` carries: its token's `auth`, the grant's `agent` claim, its `reader` and the SDK's `ctx`. */
interface RequestCall {
  agent?: string;
  auth?: AuthInfo;
  ctx: ServerContext;
  reader: Reader;
}

/**
 * Registers request `method` (the Events extension's) on `server`, its `params` checked by the SDK: `run` gives its
 * `result` and what the call's `mcp.call` line adds (`logged`), logged as `tool()` logs a call (who asked, its
 * arguments' names, its ms).
 */
export function requestHandler<P extends z.ZodObject, R extends Result>(
  { mcp }: LifeServer,
  method: string,
  params: P,
  run: (
    params: z.infer<P>,
    call: RequestCall
  ) => Promise<{ logged?: Record<string, unknown>; result: R }>
) {
  mcp.server.setRequestHandler(method, { params }, async (p, ctx) => {
    const started = performance.now();
    const auth = ctx.http?.authInfo;
    const reader = readerOf(auth);
    const { logged, result } = await run(params.parse(p), {
      agent: agentIn(auth),
      auth,
      ctx,
      reader,
    });
    log("mcp.call", {
      ...callerOf(auth, reader),
      args: argNamesOf(p),
      ...logged,
      ms: Math.round(performance.now() - started),
      tool: method,
    });
    return result;
  });
}
