import type {
  AuthInfo,
  McpServer,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import type { AgentRole } from "../../core/agent-role";
import { collectionPageOf } from "../../core/collection-page";
import { notDone } from "../../core/refused";
import type { Reader } from "../../memory/corrections/corrections";
import type { FetchOptions } from "../../memory/lookups/words";
import { readOwnerName } from "../../models/prompt-parts";
import type { Caller, CallerCapabilities } from "../connector/tool-call";
import { answerVersionOf, unchangedOf } from "../open-requests/open-requests";
import type { appKindOfAuth } from "./auth";

const WRITES = {
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
  readOnlyHint: false,
};
export const TOOL_ANNOTATIONS = {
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
  access: keyof typeof TOOL_ANNOTATIONS;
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

/** A paged read's own arguments (`ToolDefinition.paged`): its cursor is where the last page ended. */
export const TOOL_PAGE = z.object({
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
    .describe(
      "Default: 100 for agents unless the tool says otherwise; whole for owner apps"
    ),
});

/** A versioned read's `ifNot`: the `version` of the caller's last answer. */
export const IfNot = z
  .string()
  .optional()
  .describe(
    "The `version` of your last answer: when nothing changed since, only `{version, unchanged: true}`"
  );

/** A day an argument names. */
export const Day = z.iso.date().describe("YYYY-MM-DD");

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
  if (a === null || typeof a !== "object") {
    return a;
  }
  const list: unknown = Reflect.get(a, field);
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

/** Well-formed strings at the JSON wire boundary, also used for version digests. */
const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown): unknown =>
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
  const read: Record<string, unknown> = Array.isArray(a)
    ? { items: a }
    : Object.fromEntries(Object.entries(a));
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
  args !== null && typeof args === "object" ? Object.keys(args) : [];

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
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `args` with every day or instant past the replay's clock brought back to it (`now`, his day `today`): in a replayed
 * copy no read reaches past its instant by asking. Pure.
 */
export function boundedByClockOf(args: unknown, now: Date, today: string) {
  if (args === null || typeof args !== "object") {
    return args;
  }
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      if (!(TIME_ARGS.has(k) && typeof v === "string")) {
        return [k, v];
      }
      if (DAY_RE.test(v)) {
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

/**
 * Strips Zod's generated leap-year `pattern` from `format: "date-time"` and `"date"` nodes in the JSON schema shown to
 * models, keeping `format` and `description` intact. Runtime Zod validation is untouched. Pure.
 */
function withoutDatePatternOf(
  schema: Record<string, unknown>
): Record<string, unknown> {
  const isDate = schema.format === "date-time" || schema.format === "date";
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([k]) => !(isDate && k === "pattern"))
      .map(([k, v]) => [k, withoutDatePatternIn(v)])
  );
}

function withoutDatePatternIn(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutDatePatternIn);
  }
  return typeof value === "object" && value !== null
    ? withoutDatePatternOf({ ...value })
    : value;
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
    const owner = readOwnerName();
    const key = `${io} ${options.target} ${owner}`;
    const known =
      made.get(key) ??
      namingOwnerIn(withoutDatePatternOf(std.jsonSchema[io](options)), owner);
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
    ...(paged === undefined ? {} : TOOL_PAGE.shape),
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
  return { parse: (value: unknown) => ownInput.safeParse(value), schema };
};

/**
 * A server of Life's tools and its `mode`.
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
  appKind?: ReturnType<typeof appKindOfAuth>;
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

const isReadonlyArray = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value);

/** A versioned read's answer (`ToolDefinition.versioned`): its own version, the digest of what it answers, never of the files it read; only `unchangedOf` it when the caller holds that version. */
export const versionedOf = (
  read: ToolAnswer,
  ifNot: string | undefined
): ToolAnswer => {
  // Words (a person read's "no one") or a list carry no version: they answer whole.
  if (typeof read === "string" || read === null || isReadonlyArray(read)) {
    return read;
  }
  const version = answerVersionOf(jsonOf(read));
  return version === ifNot ? unchangedOf(version) : { ...read, version };
};

export function permitsApp(
  required: ConnectorTool["ownerAppOnly"],
  kind: LifeServer["appKind"]
) {
  return (
    required === undefined ||
    kind === "phone" ||
    (kind === "macApp" && required === "phoneOrMac")
  );
}
