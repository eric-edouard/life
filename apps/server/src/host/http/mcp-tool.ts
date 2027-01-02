import type {
  AuthInfo,
  McpServer,
  Result,
  ServerContext,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import type { AgentRole } from "../../core/agent-role";
import {
  clock,
  isMeasuredCopy,
  isReplayedCopy,
  SECOND,
} from "../../core/clock";
import type { CollectionPage } from "../../core/collection-page";
import { collectionPageOf } from "../../core/collection-page";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { IDS } from "../../core/log-line";
import type { RefusalKind } from "../../core/refused";
import {
  notDone,
  Refused,
  refusalClassOf,
  refusalKindOf,
} from "../../core/refused";
import { recordIntent } from "../../core/replay";
import { lap, measureLaps } from "../../core/trace";
import type { Reader } from "../../memory/corrections/corrections";
import type { FetchOptions } from "../../memory/lookups/words";
import { dayNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import { readOwnerName } from "../../models/prompt-parts";
import type { Caller, CallerCapabilities } from "../connector/tool-call";
import { answerVersionOf, unchangedOf } from "../open-requests/open-requests";
import { appKindOfAuth } from "./auth";

// How an MCP tool of Life's is registered: its arguments checked, its answer as text, every call logged (`mcp.call`).
// The connector (`mcp.ts`) and the agent tool server (`agent-service/registered-agent-tools/agent-tool-mcp.ts`) both register theirs through `tool()`.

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

/** What an agent's token may not write: his own words (`save_owner_words_to_memory`), his answer to a check, his Remove of an appointment. */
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
/**
 * Which agents' tool servers list or eager-load a tool: standing roles, a worker, or a reader (read-only worker turn).
 */
export type AgentToolRole = AgentRole | "reader" | "worker";

export interface ToolDefinition<S extends z.ZodObject> {
  access: keyof typeof ANNOTATIONS;
  /** Character budget for agent answers; owner apps always receive whole answers. */
  budget?: number;
  /** Default page size for agents on a `paged` read when `limit` is omitted (default `AGENT_PAGE`); owner apps stay whole. */
  defaultAgentLimit?: number;
  /** A read's Life-side state it may change (paths under the state dir), never his data: anything else a read changes fails `reads-cannot-write.test.ts`. */
  effects?: readonly string[];
  input: S;
  isData?: boolean;
  isHisOnly?: true;
  /** Claude starts with it loaded (`_meta["anthropic/alwaysLoad"]`): `true` everywhere or a list of agent roles. */
  isLoadedAtStart?: boolean | readonly AgentToolRole[];
  isOffered?: () => boolean;
  /** Additional capability only the main session can use in its answer. */
  mainSessionHelp?: string;
  name: string;
  /** A plain owner's app denied by ownerAppOnly can explain which device is needed. */
  ownerAppRefusal?: string;
  /** The list in its answer a caller may page (`limit`, `cursor`); unpaged, the answer stays whole. */
  paged?: string;
  /** Its run applies caller.page before building rows; transport must not slice it again. */
  pagesInRun?: true;
  run: Tool<S>;
  says: string | readonly [says: string, page: string | (() => string)];
  /** Its answer carries `version`, and `ifNot` with that version answers only `{version, unchanged: true}` (`versionedOf`). */
  versioned?: true;
}

/** One of the connector's tools (`host/http/tools/`), whatever its input: `surfaces`, the servers it is on (`reads`: a read alone). */
export interface ConnectorTool extends ToolDefinition<z.ZodObject> {
  /** Restrict both discovery and invocation to the declared Life apps. */
  ownerAppOnly?: "phone" | "phoneOrMac";
  surfaces: readonly ("connector" | "reads")[];
}

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const connectorTool = <S extends z.ZodObject>(
  def: ToolDefinition<S> & Pick<ConnectorTool, "ownerAppOnly" | "surfaces">
): ConnectorTool => def;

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
      sent = sent
        .then(() =>
          ctx.mcpReq.notify({ method: "notifications/progress", params })
        )
        .catch(() => undefined);
    },
  };
};

/** A call this long says what it cost. */
const SLOW_CALL_MS = SECOND;
/** The shortest part of a slow call its line names (`lap`). */
const LAP_MS = 50;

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
    ...(traceId ? { traceId } : {}),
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
  const shown = (text: string) => (dataOf ? asDataOf(dataOf, text) : text);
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
      withinBudgetOf((e as Error).message, budget),
      true,
      refusalKindOf(e)
    );
  }
}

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
    .max(500)
    .optional()
    .describe("Default: 100 for agents; whole for owner apps"),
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
  const { items, next } = collectionPageOf(list, { cursor, limit });
  return {
    ...a,
    [field]: items,
    ...(next === undefined ? {} : { next }),
  };
}

/** The most a read gives an agent on the reads-only server (`mode` `reads`), in characters: about 8k tokens, a fraction of its context. */
const READ_BUDGET = 30_000;
/** Default rows in an agent's paged list, within its response's character budget. */
const AGENT_PAGE = 100;

/** Well-formed strings at the JSON wire boundary, also used for version digests. */
const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    typeof v === "string" ? v.toWellFormed() : v
  );

/**
 * Read `a` as JSON within `budget` characters: past it, the head of its longest list (a read lists in its own order,
 * the most pressing first) halved until it fits, and `cut` says what was left out. A read with no list answers a refusal to narrow the read when it exceeds the budget. A read in words keeps its head, a last line saying what was cut. Pure.
 */
export function withinBudgetOf(
  a: object | string,
  budget: number,
  page?: { field?: string; cursor?: string }
): string {
  if (typeof a === "string") {
    const words = a.toWellFormed();
    if (words.length <= budget) {
      return words;
    }
    const note = `\n\n[cut: of ${words.length} characters: narrow the read (a shorter range, a filter)]`;
    return `${words.slice(0, Math.max(0, budget - note.length))}${note}`.toWellFormed();
  }
  const whole = jsonOf(a);
  if (whole.length <= budget) {
    return whole;
  }
  const refusal = (): string =>
    jsonOf({
      cut: {
        why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
      },
    });
  const read = (Array.isArray(a) ? { items: a } : a) as Record<string, unknown>;
  const [longest] = Object.entries(read)
    .filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
    .map((e) => [e, jsonOf(e[1]).length] as const)
    .sort((x, y) => y[1] - x[1]);
  if (!longest) {
    return refusal();
  }
  const [field, all] = longest[0];
  const cutOf = (count: number): Record<string, unknown> => ({
    ...read,
    cut: {
      field,
      kept: count,
      of: all.length,
      why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
    },
    [field]: all.slice(0, count),
    ...(page?.field === field
      ? { next: String(Number(page.cursor ?? 0) + count) }
      : {}),
  });
  // Each item's length once: a cut's length is its frame's, its items' and the commas between them.
  const lengths = all.map((x) => jsonOf(x).length);
  const frame = jsonOf(cutOf(0)).length - 1;
  const lengthOf = (count: number): number =>
    frame +
    String(count).length +
    (page?.field === field
      ? String(Number(page.cursor ?? 0) + count).length -
        String(Number(page.cursor ?? 0)).length
      : 0) +
    lengths.slice(0, count).reduce((n, l) => n + l + 1, -1);
  let kept = all.length;
  while (kept > 1 && lengthOf(kept) > budget) {
    kept = Math.ceil(kept / 2);
  }
  const result = kept === all.length ? whole : jsonOf(cutOf(kept));
  return result.length <= budget ? result : refusal();
}

/** A call's arguments as its `mcp.call` line keeps them: their names, never their values (his words can be in them). */
export const argNamesOf = (args: unknown) =>
  args && typeof args === "object" ? Object.keys(args) : [];

/**
 * The arguments with every string clipped to 200 chars: kept only in a frozen Life's log (`isMeasuredCopy`),
 * never his Life's.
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
/** One authenticated audience for discovery and execution. Only the connector accepts owner device claims. */
export const appKindOf = appKindOfAuth;
/**
 * Who a call's answer is handed to: the agent its grant claims or the agent tool server authenticated (a registered agent call’s `extra.agent`,
 * a reads call’s `extra.readsFor`, which no guard reads), else the OAuth client's app. None is `owner` until pairing
 * proves it.
 */
export function readerOf(auth?: AuthInfo): Reader {
  const readsFor = auth?.extra?.readsFor;
  const agent =
    agentIn(auth) ?? (typeof readsFor === "string" ? readsFor : undefined);
  return agent !== undefined && agent !== ""
    ? { id: agent, kind: "agent" }
    : { clientId: auth?.clientId ?? "", kind: "app" };
}
/**
 * Strips Zod's generated leap-year `pattern` from `format: "date-time"` and `"date"` nodes in the JSON schema shown to
 * models, keeping `format` and `description` intact. Runtime Zod validation is untouched. Pure.
 */
export function withoutDatePatternOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutDatePatternOf);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const entries: [string, unknown][] = Object.entries(value);
  const format = entries.find(([k]) => k === "format")?.[1];
  const isDate = format === "date-time" || format === "date";
  return Object.fromEntries(
    entries
      .filter(([k]) => !(isDate && k === "pattern"))
      .map(([k, v]) => [k, withoutDatePatternOf(v)])
  );
}

const stripDatePatternsFromObject = (
  schema: Record<string, unknown>
): Record<string, unknown> => {
  const entries = Object.entries(schema);
  const format = entries.find(([k]) => k === "format")?.[1];
  const isDate = format === "date-time" || format === "date";
  return Object.fromEntries(
    entries
      .filter(([k]) => !(isDate && k === "pattern"))
      .map(([k, v]) => [k, withoutDatePatternOf(v)])
  );
};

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
    const owner = readOwnerName();
    const key = `${io} ${options.target} ${owner}`;
    const known =
      made.get(key) ??
      namingOwnerIn(
        stripDatePatternsFromObject(std.jsonSchema[io](options)),
        owner
      );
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

/** `value` with every `{{owner}}` in its texts the owner's name. Pure. */
export const namingOwnerIn = (value: object, owner: string) =>
  z
    .record(z.string(), z.unknown())
    .parse(
      JSON.parse(
        JSON.stringify(value).replaceAll("{{owner}}", () =>
          JSON.stringify(owner).slice(1, -1)
        )
      )
    );

const namesOf = (names: readonly string[]) =>
  names.map((n) => `\`${n}\``).join(", ");

/** JSON schema metadata cached by the original input and its transport fields. */
const COMPILED = new WeakMap<
  z.ZodObject,
  Map<string, StandardSchemaWithJSON>
>();

/**
 * Definition `def` compiled: one transport shape declares the JSON schema and strips transport fields before the
 * original typed input validates once. Unknown arguments are refused here alone. JSON metadata is cached across
 * per-request servers; each server keeps its typed parser without erasing its input type.
 */
export const compiledToolOf = <S extends z.ZodObject>({
  input,
  paged,
  versioned,
}: Pick<ToolDefinition<S>, "input" | "paged" | "versioned">) => {
  const transportShape = {
    ...(paged === undefined ? {} : PAGE.shape),
    ...(versioned === true ? { ifNot: IfNot } : {}),
  };
  const byFields =
    COMPILED.get(input) ?? new Map<string, StandardSchemaWithJSON>();
  COMPILED.set(input, byFields);
  const key = `${paged ?? ""} ${versioned ?? ""}`;
  const schema =
    byFields.get(key) ??
    standardSchemaOf(input.extend(transportShape).strict());
  byFields.set(key, schema);
  const transport = new Set(Object.keys(transportShape));
  const ownInput = z.preprocess((value, ctx) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    const own = Object.fromEntries(
      Object.entries(value).filter(([name]) => !transport.has(name))
    );
    const unknown = Object.keys(own).filter(
      (name) => !Object.hasOwn(input.shape, name)
    );
    if (unknown.length > 0) {
      const takes = [...Object.keys(input.shape), ...transport];
      ctx.issues.push({
        code: "custom",
        input: value,
        message: `Unknown argument ${namesOf(unknown)}. ${takes.length > 0 ? `It takes ${namesOf(takes)}.` : "It takes none."}`,
      });
    }
    return own;
  }, input);
  return { parse: ownInput.safeParse, schema };
};

/**
 * A server of Life's tools and its `mode`: `connector`, his apps' and paired agents'; `reads`, the connector's reads
 * alone, for every agent session of his own Life (`buildServer("reads")`, `isReadingThisLife`): a tool that is not a `read` is never theirs, and a read stays within `READ_BUDGET`; `registered-agent-tools`, a
 * registered agent's (`agent-service/registered-agent-tools/agent-tool-mcp.ts`): in a replayed copy its writes are its agents' own state (a card, a wait, a
 * note), so they run there as well as being kept as intents; a write at the connector is only kept, never done.
 * `pages`: each tool's tool page, its full answer and argument rules, opened with `fetch("ask/<tool>")`: kept out of
 * its description, so a client loads it only for a tool it uses.
 */
export interface LifeServer {
  /** Agent role this server serves (`reads` or `registered-agent-tools`), for per-role eager tool loading. */
  agentRole?: AgentToolRole;
  /** Tools omitted when building a narrowed server (e.g. narrow `/reads` roles). */
  onlyLifeLookups?: boolean;
  excludeTools?: ReadonlySet<string>;
  /** Serves the main session, whose own conversation his Ask Life thread is. */
  isMainSession?: true;
  /** Authenticated connector audience. Omitted on the offline tool catalog. */
  appKind?: ReturnType<typeof appKindOf>;
  spokenEvidence?: FetchOptions["spokenEvidence"];
  mcp: McpServer;
  mode: "connector" | "registered-agent-tools" | "reads";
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
  ...(server.onlyLifeLookups === true
    ? {}
    : { messageFiles: server.mode === "connector" ? "path" : "words" }),
  requiresSaid: false,
  word: agent === undefined ? "his" : "agent",
  writesQuietLine: false,
});

/** Tool text `text` as a reader sees it: `{{owner}}` his name now, never a pronoun (`agent-tool-server-roles.test.ts`). */
export const namingOwner = (text: string) =>
  text.replaceAll("{{owner}}", () => readOwnerName());

/** A tool page this short is said in the description: opening it would cost its reader more than reading it. */
const INLINE_PAGE_CHARS = 300;

/** A tool's `says` as its short line and its tool page (none for a tool whose line is whole), the page made now. */
export const saysOf = (says: ToolDefinition<z.ZodObject>["says"]) => {
  if (typeof says === "string") {
    return [says, undefined] as const;
  }
  const [line, given] = says;
  const page = typeof given === "string" ? given : given();
  return page.length <= INLINE_PAGE_CHARS
    ? ([`${line} ${page}`, undefined] as const)
    : ([line, page] as const);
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
  `${isHisOnly ? "{{owner}}'s token only. " : ""}${line}${hasPage ? ` More: \`fetch("ask/${name}")\`.` : ""}`;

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
  const annotations = ANNOTATIONS[access];
  const { parse, schema } = compiledToolOf(def);
  const parsedOf = (args: unknown, isReplayed: boolean) => {
    const parsed = parse(
      isReplayed && annotations.readOnlyHint
        ? boundedByClockOf(args, clock(), dayNow())
        : args
    );
    const paging = PAGE.safeParse(def.paged === undefined ? {} : args);
    const version = IfNot.safeParse(
      def.versioned && args !== null && typeof args === "object"
        ? Reflect.get(args, "ifNot")
        : undefined
    );
    return { parsed, paging, version };
  };
  const [line, page] = saysOf(description);
  if (page) {
    server.pages.set(name, page);
  }
  // An agent's reads (the reads-only server's, or an agent's grant on the connector) stay within `READ_BUDGET`; his own
  // apps', which carry no agent claim, are whole.
  const withTransport = (
    a: ToolAnswer,
    pageArgs: z.infer<typeof PAGE>,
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
        server.mode === "connector" ? appKindOf(ctx.http?.authInfo) : "other";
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
        ...(traceId ? { traceId } : {}),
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

/** A versioned read's answer (`ToolDefinition.versioned`): its own version, the digest of what it answers, never of the files it read (what it reads may change with the clock under the same files); only `unchangedOf` it when the caller holds that version. */
const versionedOf = (
  read: ToolAnswer,
  ifNot: string | undefined
): ToolAnswer => {
  // Words (a person read's "no one") or a list carry no version: they answer whole.
  if (typeof read === "string" || read === null || Array.isArray(read)) {
    return read;
  }
  const version = answerVersionOf(jsonOf(read));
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

function permitsApp(
  required: ConnectorTool["ownerAppOnly"],
  kind: LifeServer["appKind"]
) {
  return (
    required === undefined ||
    kind === "phone" ||
    (kind === "macApp" && required === "phoneOrMac")
  );
}
