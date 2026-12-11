import type {
  AuthInfo,
  McpServer,
  Result,
  ServerContext,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { clock, isMeasuredCopy, isReplayedCopy } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { IDS, refusalClassOf } from "../../core/log-line";
import type { RefusalKind } from "../../core/refused";
import { notDone, Refused, refusalKindOf } from "../../core/refused";
import { recordIntent } from "../../core/replay";
import type { Reader } from "../../memory/corrections/visibility";
import { DELIVERED_NOTE_MAX } from "../../memory/decisions/agent-question-lines";
import { MAX_PAGE } from "../../memory/store/page-cursor";
import { dayNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import { answerVersionOf, unchangedOf } from "../cards/inbox";
import type { Caller, CallerCapabilities } from "../connector/tool-call";

// How an MCP tool of Life's is registered: its arguments checked, its answer as text, every call logged (`mcp.call`).
// The connector (`mcp.ts`) and the desk's door (`desk/door/door-mcp.ts`) both register theirs through `tool()`.

// How a tool's access shows to clients (MCP's annotations). `correct_memory`, `change_directory_entry` and `change_todo_item`
// stay on the `life:read` token: one owner, checked by `sub`. A `write` is destructive (a merge of two people is hard to
// undo), so clients ask first; a `reversible` write (`change_todo_item`: his own Reminders, a remove goes to Recently
// Deleted, and Life's ledger) loses nothing and is easy to undo: not destructive, so an agent uses it unattended.
const WRITES = {
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
  readOnlyHint: false,
};
const ANNOTATIONS = {
  read: { destructiveHint: false, openWorldHint: false, readOnlyHint: true },
  reversible: { ...WRITES, destructiveHint: false },
  write: WRITES,
};

/** What an agent's token may not write: his own words (`tell_life`), his answer to a check, his Remove of an appointment. */
export const notHis = () =>
  notDone("this app was paired as an agent, and an agent's words are not his.");

/** What a tool answers: words, an object, a list, or nothing. */
export type ToolAnswer =
  | string
  | Record<string, unknown>
  | readonly unknown[]
  | null;

/** A tool's work: its arguments and its caller. */
export type Tool<S extends z.ZodObject> = (
  args: z.infer<S>,
  caller: Caller<LifeServer>
) => Promise<ToolAnswer>;

/**
 * One tool: its `name`, `says` (its description whole, or its short line then its tool page, made when it is
 * registered when it reads live settings; `tool()` ends the line with how to open the page, `saysOf`), its `input`, its `access` (never a default: a tool is never a write by
 * omission), `isData` (its answers are data, wrapped as such where they are made, `asDataOf`; by default each read an
 * agent makes, his own app's staying plain JSON), `isHisOnly` (his own token alone: a paired agent's call is refused,
 * `notHis`), `isOffered` (false: not registered, as while its source or output is off) and its `run`.
 */
export interface ToolDefinition<S extends z.ZodObject> {
  access: keyof typeof ANNOTATIONS;
  /** A read's Life-side state it may change (paths under the state dir), never his data: anything else a read changes fails `reads-cannot-write.test.ts`. */
  effects?: readonly string[];
  input: S;
  isData?: boolean;
  isHisOnly?: true;
  isOffered?: () => boolean;
  name: string;
  /** The list in its answer a caller may page (`limit`, `cursor`); unpaged, the answer stays whole. */
  paged?: string;
  run: Tool<S>;
  says: string | readonly [says: string, page: string | (() => string)];
  /** Its answer carries `version`, and `ifNot` with that version answers only `{version, unchanged: true}` (`versionedOf`). */
  versioned?: true;
}

/** One of the connector's tools (`host/http/tools/`), whatever its input: `surfaces`, the servers it is on (`reads`: a read alone). */
export interface ConnectorTool extends ToolDefinition<z.ZodObject> {
  surfaces: readonly ("connector" | "reads")[];
}

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const connectorTool = <S extends z.ZodObject>(
  def: ToolDefinition<S> & Pick<ConnectorTool, "surfaces">
): ConnectorTool => def;

const respond = (body: string, isError: boolean, refusal?: RefusalKind) => ({
  content: [{ text: body, type: "text" as const }],
  isError,
  ...(refusal ? { _meta: { "life/refusal": refusal } } : {}),
});

/**
 * The answer as text, JSON sent once as text (null: the question named nothing to look for), in the data tag as tool
 * `dataOf` when given (`asDataOf`); a throw is an error to the client, never wrapped: its words are Life's, and a
 * refusal's kind (`Refused`) rides in `_meta` `life/refusal`.
 */
async function answer(
  run: () => ReturnType<Tool<z.ZodObject>>,
  budget: number,
  dataOf?: string
) {
  const shown = (text: string) => (dataOf ? asDataOf(dataOf, text) : text);
  try {
    const a = await run();
    if (a === null) {
      return respond("Give more to look for.", true);
    }
    return respond(shown(withinBudgetOf(a, budget)), false);
  } catch (e) {
    return respond((e as Error).message, true, refusalKindOf(e));
  }
}

/** Default page size for paged MCP reads (`PAGE.limit` when omitted). */
const PAGE_DEFAULT_LIMIT = MAX_PAGE;

/** A paged read's own arguments (`ToolDefinition.paged`): its cursor is where the last page ended. */
const PAGE = z.object({
  cursor: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe("The `next` of the last page"),
  limit: z
    .int()
    .min(1)
    .max(PAGE_DEFAULT_LIMIT)
    .optional()
    .describe("Max items this page (default page size when the list is paged)"),
});

/**
 * The page of `a`'s `field` a caller asked for (from `cursor`, `limit` long), with `next` when more follow; asked for
 * nothing, `a` whole. ponytail: an offset, so a list that changes between pages shifts; a keyed cursor if it matters.
 */

export function answerPageOf<A>(
  a: A,
  field: string,
  limit?: number,
  cursor?: string
): A | Record<string, unknown> {
  const list = (a as Record<string, unknown> | null)?.[field];
  if ((limit === undefined && cursor === undefined) || !Array.isArray(list)) {
    return a;
  }
  const from = Number(cursor ?? 0);
  const to = limit === undefined ? list.length : from + limit;
  return {
    ...a,
    [field]: list.slice(from, to),
    ...(to < list.length ? { next: String(to) } : {}),
  };
}

/** The most a read gives an agent on the reads-only server (`mode` `reads`), in characters: about 8k tokens, a fraction of its context. */
const READ_BUDGET = 30_000;
/** His own app's connector reads: whole enough for sync, still capped. */
const HIS_READ_BUDGET =
  DELIVERED_NOTE_MAX * MAX_PAGE + DELIVERED_NOTE_MAX * MAX_PAGE;
/** Writes are not character-clipped; still a finite ceiling so reads never share an infinity escape hatch. */
const WRITE_BUDGET = Number.MAX_SAFE_INTEGER;

const toolCallBudget = (
  isWrite: boolean,
  isBudgeted: boolean
): typeof READ_BUDGET | typeof WRITE_BUDGET | typeof HIS_READ_BUDGET => {
  if (isWrite) {
    return WRITE_BUDGET;
  }
  return isBudgeted ? READ_BUDGET : HIS_READ_BUDGET;
};

/**
 * Read `a` as JSON within `budget` characters: past it, the head of its longest list (a read lists in its own order,
 * the most pressing first) halved until it fits, and `cut` says what was left out. A read with no list stays whole:
 * its runtime's own cap holds it. A read in words keeps its head, a last line saying what was cut. Pure.
 */
export function withinBudgetOf(a: object | string, budget: number) {
  if (typeof a === "string") {
    return a.length <= budget
      ? a
      : `${a.slice(0, budget)}\n\n[cut: ${budget} of ${a.length} characters kept: narrow the read (a shorter range, a filter)]`;
  }
  const whole = JSON.stringify(a);
  if (whole.length <= budget || Array.isArray(a)) {
    return whole;
  }
  const read = a as Record<string, unknown>;
  const [longest] = Object.entries(read)
    .filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
    .map((e) => [e, JSON.stringify(e[1]).length] as const)
    .sort((x, y) => y[1] - x[1]);
  if (!longest) {
    return whole;
  }
  const [field, all] = longest[0];
  const cutOf = (count: number) => ({
    ...read,
    cut: {
      field,
      kept: count,
      of: all.length,
      why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
    },
    [field]: all.slice(0, count),
  });
  // Each item's length once: a cut's length is its frame's, its items' and the commas between them.
  const lengths = all.map((x) => JSON.stringify(x).length);
  const frame = JSON.stringify(cutOf(0)).length - 1;
  const lengthOf = (count: number) =>
    frame +
    String(count).length +
    lengths.slice(0, count).reduce((n, l) => n + l + 1, -1);
  let kept = all.length;
  while (kept > 1 && lengthOf(kept) > budget) {
    kept = Math.ceil(kept / 2);
  }
  return kept === all.length ? whole : JSON.stringify(cutOf(kept));
}

/** A call's arguments as its `mcp.call` line keeps them: their names, never their values (his words can be in them). */
export const argNamesOf = (args: unknown) =>
  args && typeof args === "object" ? Object.keys(args) : [];

/**
 * The arguments with every string clipped to 200 chars: kept only in a frozen Life's log (a question case's clone,
 * `isMeasuredCopy`, removed after the case; its bench reads them back, `openedOf` in scripts/evals/question-cases.ts), never his Life's.
 */
const cut = (args: unknown) =>
  JSON.parse(
    JSON.stringify(args, (_, v) => (typeof v === "string" ? clip(v, 200) : v))
  );

/** What a write answers in a replayed copy: kept as an intent, never done. */
export const RECORDED = "Recorded (replay): not done.";

/** The arguments a read may name a day or an instant in. */
const TIME_ARGS = new Set([
  "after",
  "at",
  "before",
  "date",
  "day",
  "from",
  "since",
  "to",
  "until",
]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `args` with every day or instant past the replay's clock brought back to it (`now`, his day `today`): in a replayed
 * copy no read reaches past its instant by asking. Pure.
 */
export function boundedByClockOf(args: unknown, now: Date, today: string) {
  if (!args || typeof args !== "object") {
    return args;
  }
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      if (!(TIME_ARGS.has(k) && typeof v === "string")) {
        return [k, v];
      }
      if (DAY.test(v)) {
        return [k, v > today ? today : v];
      }
      const at = Date.parse(v);
      return [k, at > now.getTime() ? now.toISOString() : v];
    })
  );
}

/** Who asked, on every `mcp.call` line: the OAuth client, its grant's agent claim and the reader its answer went to. */
export const callerOf = (auth?: AuthInfo, reader = readerOf(auth)) => ({
  agent: agentIn(auth),
  client: auth?.clientId,
  reader,
});
export const agentIn = (auth?: AuthInfo) =>
  typeof auth?.extra?.agent === "string" ? auth.extra.agent : undefined;
/** Whether a call is his phone's Life app: the `phone` claim (`auth.ts`, a native QR-only proof or existing Mac-link proof) and no agent, on the connector. Nothing else sets it. */
export const phoneIn = (server: LifeServer, auth?: AuthInfo) =>
  server.mode === "connector" &&
  auth?.extra?.phone === true &&
  agentIn(auth) === undefined;
/**
 * Who a call's answer is handed to: the agent its grant claims or its door authenticated (a desk door's `extra.agent`,
 * a reads door's `extra.readsFor`, which no guard reads), else the OAuth client's app. None is `owner` until pairing
 * proves it.
 */
export function readerOf(auth?: AuthInfo): Reader {
  const readsFor = auth?.extra?.readsFor;
  const agent =
    agentIn(auth) ?? (typeof readsFor === "string" ? readsFor : undefined);
  return agent
    ? { id: agent, kind: "agent" }
    : { clientId: auth?.clientId ?? "", kind: "app" };
}
/**
 * The schema clients see, its JSON made once per target; every call reaches `tool()`, which validates it: invalid
 * arguments are logged like any call.
 */
const standardSchemaOf = (s: z.ZodObject): StandardSchemaWithJSON => {
  const std = s["~standard"];
  const made = new Map<string, Record<string, unknown>>();
  type Options = Parameters<typeof std.jsonSchema.input>[0];
  const once = (
    io: "input" | "output",
    options: Options
  ): Record<string, unknown> => {
    const key = `${io} ${options.target}`;
    const known = made.get(key) ?? std.jsonSchema[io](options);
    made.set(key, known);
    return known;
  };
  return {
    "~standard": {
      ...std,
      jsonSchema: {
        input: (options: Options): Record<string, unknown> =>
          once("input", options),
        output: (options: Options): Record<string, unknown> =>
          once("output", options),
      },
      validate: (value: unknown): { value: unknown } => ({ value }),
    },
  };
};

/** A definition's strict input and the schema clients see: fixed by the definition, so made once per process. */
interface CompiledTool {
  input: z.ZodObject;
  schema: StandardSchemaWithJSON;
}
const COMPILED = new WeakMap<z.ZodObject, Map<string, CompiledTool>>();

/**
 * Definition `def` compiled: every input strict, here alone (an argument no tool reads is refused, never silently
 * dropped), with its paging and `ifNot` fields. Made on its input's first server and reused by every later one, each
 * request's included (a door's definition is made per request, its input is not); its description is not compiled (a
 * lazy page reads live settings per request).
 */
export const compiledToolOf = ({
  input,
  paged,
  versioned,
}: Pick<
  ToolDefinition<z.ZodObject>,
  "input" | "paged" | "versioned"
>): CompiledTool => {
  const byFields = COMPILED.get(input) ?? new Map<string, CompiledTool>();
  COMPILED.set(input, byFields);
  const key = `${paged ?? ""} ${versioned ?? ""}`;
  const known = byFields.get(key);
  if (known) {
    return known;
  }
  const strict = input
    .extend(paged === undefined ? {} : PAGE.shape)
    .extend(versioned === true ? { ifNot: IfNot } : {})
    .strict();
  const compiled = { input: strict, schema: standardSchemaOf(strict) };
  byFields.set(key, compiled);
  return compiled;
};

/**
 * A server of Life's tools and its `mode`: `connector`, his apps' and paired agents'; `reads`, the connector's reads
 * alone, for his own Life's main session and agents on pi and a frozen copy's (`buildServer("reads")`,
 * `isSecondLifeReading`): a tool that is not a `read` is never theirs, and a read stays within `READ_BUDGET`; `door`, a
 * desk agent's (`desk/door/door-mcp.ts`): in a replayed copy its writes are its agents' own state (a card, a wait, a
 * note), so they run there as well as being kept as intents; a write at the connector is only kept, never done.
 * `pages`: each tool's tool page, its full answer and argument rules, opened with `fetch("ask/<tool>")`: kept out of
 * its description, so a client loads it only for a tool it uses.
 */
export interface LifeServer {
  mcp: McpServer;
  mode: "connector" | "door" | "reads";
  pages: Map<string, string>;
}

/** A new server of `mode`, over `mcp`, with no page yet. */
export const lifeServerOf = (
  mode: LifeServer["mode"],
  mcp: McpServer
): LifeServer => ({ mcp, mode, pages: new Map() });

/** A read by his own app: his token (no agent claim), on the connector (the reads-only server serves agents). */
/** What a caller of `server` may do, by its agent claim (`agent`): his own read is his token's, on the connector alone. */
export const capabilitiesAtConnector = (
  server: LifeServer,
  agent?: string
): CallerCapabilities => ({
  actsOnHisTurnOnly: false,
  isHisRead: server.mode === "connector" && agent === undefined,
  requiresSaid: false,
  word: agent === undefined ? "his" : "agent",
  writesQuietLine: false,
});

/** A tool's `says` as its short line and its tool page (none for a tool whose line is whole), the page made now. */
export const saysOf = (says: ToolDefinition<z.ZodObject>["says"]) => {
  if (typeof says === "string") {
    return [says, undefined] as const;
  }
  const [line, page] = says;
  return [line, typeof page === "string" ? page : page()] as const;
};

/**
 * Tool `name`'s description: `line`, opened by `His token only.` for a tool his own token alone may call (`isHisOnly`),
 * ended by how to open its tool page when it has one: each tool's facts said once, in its definition.
 */
export const descriptionOf = (
  name: string,
  line: string,
  hasPage: boolean,
  isHisOnly?: true
) =>
  `${isHisOnly ? "His token only. " : ""}${line}${hasPage ? ` More: \`fetch("ask/${name}")\`.` : ""}`;

/**
 * Registers one tool (`ToolDefinition`), unless it is not offered or not on this server's `mode` (a connector tool's
 * `surfaces`); a tool that is not a read on the reads-only server is a mistake, thrown. Each call logs
 * who asked (OAuth client, agent claim), its arguments' names, whether the tool only reads (`read`), and what surfaced
 * without its text: length, cited ids, error and, for an error, its class (`refused`), and the steps it reported with
 * their ms.
 */
export function tool<S extends z.ZodObject>(
  server: LifeServer,
  def: ToolDefinition<S> & Partial<Pick<ConnectorTool, "surfaces">>
) {
  const {
    access,
    isData,
    isHisOnly,
    isOffered,
    name,
    says: description,
    surfaces,
  } = def;
  const on: readonly LifeServer["mode"][] = surfaces ?? [server.mode];
  if (access !== "read" && on.includes("reads")) {
    throw new Error(`${name} is not a read: never on the reads-only server.`);
  }
  if (!on.includes(server.mode) || isOffered?.() === false) {
    return;
  }
  const annotations = ANNOTATIONS[access];
  const { input: inputSchema, schema } = compiledToolOf(def);
  const [line, page] = saysOf(description);
  if (page) {
    server.pages.set(name, page);
  }
  server.mcp.registerTool(
    name,
    {
      annotations,
      description: descriptionOf(name, line, page !== undefined, isHisOnly),
      inputSchema: schema,
    },
    async (args, ctx) => {
      const started = performance.now();
      const { progressToken, "life/answerKey": key } = ctx.mcpReq._meta ?? {};
      // The steps go in order, and all before the result.
      let sent = Promise.resolve();
      let progress = 0;
      // Every step reported, with its ms from the call's start: where a slow action spent its time; a run of one step (a
      // streamed answer's `words`) is one entry with its `count`.
      const steps: { count?: number; ms: number; step: unknown }[] = [];
      const agent = agentIn(ctx.http?.authInfo);
      const isBudgeted =
        server.mode === "reads" ||
        (server.mode === "connector" && agent !== undefined);
      const caller: Caller<LifeServer> = {
        agent,
        can: capabilitiesAtConnector(server, agent),
        isBudgeted,
        isHisPhone: phoneIn(server, ctx.http?.authInfo),
        server,
        ...(typeof key === "string" ? { answerKey: key } : {}),
        reader: readerOf(ctx.http?.authInfo),
        report: (step) => {
          const stepName = step.step ?? "plan";
          const last = steps.at(-1);
          if (last?.step === stepName) {
            last.count = (last.count ?? 1) + 1;
          } else {
            steps.push({
              ms: Math.round(performance.now() - started),
              step: stepName,
            });
          }
          if (progressToken !== undefined) {
            progress += 1;
            const params = {
              message: JSON.stringify(step),
              progress,
              progressToken,
            };
            // A closed stream never fails the action.
            sent = sent
              .then(() =>
                ctx.mcpReq.notify({ method: "notifications/progress", params })
              )
              .catch(() => undefined);
          }
        },
      };
      const isDataCall = isData ?? (access === "read" && !caller.can.isHisRead);
      const isReplayed = isReplayedCopy();
      const parsed = inputSchema.safeParse(
        isReplayed && annotations.readOnlyHint
          ? boundedByClockOf(args, clock(), dayNow())
          : args
      );
      const result = await answer(
        () => {
          // A replayed copy keeps every write as an intent, as sent (what an agent tried is the replay's score); only a
          // door's runs, inside the copy, whose outward exits all refuse (`refuseOutwardInCopy`).
          if (isReplayed && !annotations.readOnlyHint) {
            recordIntent({ agent, args, tool: name });
            if (server.mode !== "door") {
              return Promise.resolve(RECORDED);
            }
          }
          if (!parsed.success) {
            throw new Refused(
              "invalid_arguments",
              `Invalid arguments: ${z.prettifyError(parsed.error)}`
            );
          }
          if (isHisOnly && agent) {
            throw notHis();
          }
          return runOwn(def, parsed.data, caller);
        },
        toolCallBudget(!annotations.readOnlyHint, isBudgeted),
        isDataCall ? name : undefined
      );
      await sent;
      const body = result.content.map((c) => c.text).join("");
      log("mcp.call", {
        ...callerOf(ctx.http?.authInfo, caller.reader),
        args: isMeasuredCopy() ? cut(args) : argNamesOf(args),
        chars: body.length,
        error: result.isError,
        ids: [...new Set(body.match(IDS))],
        ms: Math.round(performance.now() - started),
        read: annotations.readOnlyHint,
        ...(result.isError
          ? { refused: result._meta?.["life/refusal"] ?? refusalClassOf(body) }
          : {}),
        ...(steps.length ? { steps } : {}),
        tool: name,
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
    const { logged, result } = await run(p as z.infer<P>, {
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

/** Runs a tool on its own arguments: its page (`paged`) and version (`versioned`) are the definition's, taken off them and applied to its answer. */
function runOwn<S extends z.ZodObject>(
  def: ToolDefinition<S>,
  data: z.infer<ReturnType<typeof compiledToolOf>["input"]>,
  caller: Caller<LifeServer>
) {
  const { paged, run, versioned, input } = def;
  const { cursor, limit, ...unpaged } = data as z.infer<typeof PAGE>;
  const base = paged ? unpaged : data;
  const { ifNot, ...own } = base as { ifNot?: string };
  return run(input.parse(versioned ? own : base), caller)
    .then((a) => (paged ? answerPageOf(a, paged, limit, cursor) : a))
    .then((a) => (versioned ? versionedOf(a, ifNot) : a));
}

/** A versioned read's answer (`ToolDefinition.versioned`): its own version, the digest of what it answers, never of the files it read (what it reads may change with the clock under the same files); only `unchangedOf` it when the caller holds that version. */
const versionedOf = (
  read: ToolAnswer,
  ifNot: string | undefined
): ToolAnswer => {
  // Words (a person read's "no one") or a list carry no version: they answer whole.
  if (typeof read === "string" || read === null || Array.isArray(read)) {
    return read;
  }
  const version = answerVersionOf(JSON.stringify(read));
  return version === ifNot ? unchangedOf(version) : { ...read, version };
};

/** A versioned read's `ifNot`: the `version` of the caller's last answer. */
export const IfNot = z
  .string()
  .optional()
  .describe(
    "The `version` of your last answer: when nothing changed since, only `{version, unchanged: true}`"
  );

/** A day an argument names. */
export const Day = z.iso.date().describe("YYYY-MM-DD");
