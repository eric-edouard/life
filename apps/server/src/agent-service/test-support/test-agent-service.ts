import "../../test-data/only-in-tests";
import type { Changes, Database, SQLQueryBindings } from "bun:sqlite";
import { expect, onTestFinished, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { appendFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  agentOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { handedCountOf } from "../../agent-service-reads/turn-event-reads";
import type { AgentPower } from "../../core/agent-role";
import { clock, DAY, HOUR, iso } from "../../core/clock";
import type { ListenedSource } from "../../events/events";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_REVISION_ASKED,
} from "../../events/events";
import type { TurnRules } from "../../host/http/tools/shared-write";
import * as heyLifeRequestEndModule from "../../host/status/hey-life-request-end";
import { OWNER } from "../../memory/identity/read-truth";
import type { MatterView } from "../../memory/matters/matters";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import {
  CORRECTIONS,
  MATTER_LOG,
  OBSERVATIONS,
  UNITS,
} from "../../memory/store/memory-paths";
import { dayNow } from "../../memory/time/zone-store";
import * as readUnitsModule from "../../memory/units/read-units";
import type { Observation } from "../../records/observation";
import type { SourceEvent } from "../../records/source";
import { TOP_AT } from "../../records/unit";
import { unit } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import type {
  MainSessionAsk,
  MainSessionLine,
} from "../../wire/main-session-wire";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import {
  endAssignment,
  register,
  setAssignmentWakeConditions,
  tellAssignment,
} from "../assignments/assignment-writes";
import { askLife } from "../main-session/main-session";
import {
  askScopeOfAsk,
  turnsIn,
} from "../main-session/main-session-turn-state";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import { ENDS_WORK } from "../registered-agent-tools/registered-agent-tool";
import { refuseAgentToolCall } from "../registered-agent-tools/turn-refusal";
import {
  activeTurnCredentialOf,
  agentToolConnectionOf,
  issueTurnCredential,
  revokeTurnCredential,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore, runWrite } from "../store/agent-service-writes";
import { wakeDue } from "../wakes/wake-due";
import { fakeRuntime } from "./fake-runtime";

/** A live main turn for direct handoff tests. Retries reuse the same owner entry. */
export function seedOwnerTurn({ db }: AgentService, words: string): number {
  const turn = 74;
  const turns = turnsIn(db);
  if (!turns.has(turn)) {
    const entry = openEntry(db, { words });
    turns.set(turn, {
      acts: [],
      entry,
      followUps: new Map(),
      isTap: false,
      say: () => undefined,
      words: [
        {
          ask: askScopeOfAsk(undefined, entry),
          isSpoken: false,
          screen: "null",
          text: words,
        },
      ],
    });
  }
  return turn;
}

export type TestAgentService = ReturnType<typeof setup>;

// The agent service's tests' helpers: a fake runtime, the clock faked, a made-up chat (`wait-deadlines-and-events.test.ts`), a made-up book.

/** `db` written through the store's `writing`, for a test's made-up rows: `seeding(agentService.db).run(…)` as `db.run(…)`. */
export const seeding = (
  db: Database
): { run: (sql: string, ...bindings: SQLQueryBindings[][]) => Changes } => ({
  run: (sql: string, ...bindings: SQLQueryBindings[][]): Changes =>
    runWrite(db, sql, ...bindings),
});

/** The main session answering him since `at`: its agent, and the end of that turn. */
export function startMainTurn(agentService: AgentService, at = clock()) {
  const { db } = agentService;
  const agent =
    agentInRole(db, "main")?.id ??
    register(agentService, {
      brief: "Test main brief.",
      role: "main",
      runtime: "claude",
    });
  const { lastInsertRowid } = seeding(db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) select agent_id, id, 'answer', ? from assignment where agent_id = ?",
    [iso(at.getTime()), agent]
  );
  return {
    agent,
    end: () => {
      seeding(db).run("update turn set ended_at = ? where id = ?", [
        iso(clock().getTime()),
        lastInsertRowid,
      ]);
    },
  };
}

export const T0 = Date.UTC(2026, 10, 18, 9, 0);
export const ANA = { chat: "Test Ana", from_me: false };

/** The event loop's next turn: what is pending in memory has run by then, with no real time. */
const nextTurn = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

/** Lets every pending promise of the in-memory agent service run: a few turns of the event loop. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) {
    await nextTurn();
  }
};

export const advance = (ms: number) =>
  setSystemTime(new Date(clock().getTime() + ms));
export const ahead = (ms: number) => iso(clock().getTime() + ms);

export function waitAssignments(agentService: AgentService, ...ids: string[]) {
  const until = ahead(DAY);
  for (const id of ids) {
    seeding(agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [until, id]
    );
  }
}

/** The fields every agent's card writes (`ask`, `push`, `recommended`: its best option's id). */
export const ownerRequestFields = (recommended: string) => ({
  ask: "Decide it",
  push: "none" as const,
  recommended,
});

/** A chat store whose messages are `list`, row by row, as `incoming` and `read` see it. */
export const chatSource = (list: SourceEvent[]): ListenedSource => ({
  incoming: (from = 0) => ({
    end: list.length + 1,
    rows: list
      .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
      .filter((r) => r.row >= from),
  }),
  kind: "chat",
  label: "WhatsApp",
  name: "whatsapp",
  read: (since: Date) => list.filter((e) => e.at >= since.toISOString()),
  onMap: false,
  silentAfter: 0,
});

/** A test's agent service, its clock faked from `T0` until the test ends (call it in a test or `beforeEach`, never a file's top). */
export function setup() {
  setSystemTime(new Date(T0));
  // The real clock back after each test: a faked one left set broke the next file's tests in one `bun test` (#2093).
  onTestFinished(() => setSystemTime());
  const wakeIntent = spyOn(
    heyLifeRequestEndModule,
    "readHeyLifeRequestEnd"
  ).mockResolvedValue({ intent: "request", last: 1 });
  onTestFinished(() => wakeIntent.mockRestore());
  const dir = mkdtempSync(join(tmpdir(), "life-agent-service-"));
  const fake = fakeRuntime();
  const messages: SourceEvent[] = [];
  const path = join(dir, "agent-service.sqlite");
  const agentService: AgentService = {
    db: openAgentServiceStore(path),
    latestMessages: () =>
      Promise.resolve({ calls: [], chats: [], more: 0, seen: {} }),
    ownerSituation: () => Promise.resolve({ built: "", text: "" }),
    runningMatters: () => Promise.resolve({ matters: [] }),
    runtimes: { fake: fake.runtime },
    sources: [chatSource(messages)],
  };
  /** A message in a made-up chat, now. */
  const write = (chat = "Test Ana") => {
    const id = `whatsapp:m${messages.length + 1}`;
    messages.push({
      at: clock().toISOString(),
      chat,
      fromMe: false,
      id,
      sender: chat,
      source: "whatsapp",
      text: "hello",
    });
    return id;
  };
  /** The agent's turn ends, as its runtime reports it. */
  const end = async (id: string, failed = false) => {
    const s = fake.sessions.get(agentOf(agentService.db, id)?.session ?? "");
    if (s) {
      s.running = false;
    }
    await settleAgentTurn(
      agentService,
      openTurn(agentService.db, id)?.id ?? 0,
      {
        ok: !failed,
      }
    );
  };
  /** A registered agent after its first turn: waiting for Ana's messages until `until`. */
  const waiting = async (until = HOUR) => {
    const id = register(agentService, {
      brief: "Test brief: follow up with Ana",
      folder: dir,
      runtime: "fake",
    });
    await wakeDue(agentService);
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(until),
    });
    await end(id);
    return id;
  };
  const turns = (id: string) =>
    agentService.db
      .query<{ cause: string; outcome: string | null }, [string]>(
        "select cause, outcome from turn where agent_id = ? order by id"
      )
      .all(id);
  const queue = (id: string, eventId: string, name = "message.received") => {
    const now = clock().toISOString();
    const payload =
      name === OWNER_REQUEST_ANSWERED
        ? { answer: { at: now } }
        : name === OWNER_REQUEST_REVISION_ASKED
          ? { revision: { at: now } }
          : {};
    return seeding(agentService.db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, ?, ?, ?)",
      [asgOf(agentService, id), eventId, name, JSON.stringify(payload), now]
    );
  };
  const eventRow = (id: string, eventId: string) =>
    agentService.db
      .query<
        {
          consumed_at: string | null;
          dropped_at: string | null;
          handed: number;
        },
        [string, string]
      >(
        `select ${handedCountOf("event")} as handed, consumed_at, dropped_at from event where assignment_id = ? and event_id = ?`
      )
      .get(asgOf(agentService, id), eventId);
  return {
    agentService,
    dir,
    end,
    eventRow,
    fake,
    path,
    queue,
    seed: seeding(agentService.db),
    turns,
    waiting,
    write,
  };
}

/** A tool of rules `rules` (`args`) of agent `id`, as its agent tool server calls it: refused first as the agent tool server refuses (`refuseAgentToolCall`), then `act`. */
export async function withAgentTools<T>(
  agentService: AgentService,
  id: string,
  rules: TurnRules,
  args: { keep?: unknown; withdraw?: unknown },
  act: () => T | Promise<T>
) {
  refuseAgentToolCall(
    agentService,
    rules,
    args,
    openTurn(agentService.db, id),
    agentOf(agentService.db, id),
    on(agentService, id)
  );
  return await act();
}

/** `finish_assignment` with "done", as agent `id`'s agent tool server calls it (`withAgentTools`). */
export const finishAssignmentViaTool = (
  agentService: AgentService,
  id: string
) =>
  withAgentTools(agentService, id, ENDS_WORK, {}, () =>
    endAssignment(agentService, on(agentService, id), "done")
  );

/** Marks event `eventId` of assignment `assignment` handed to `times` made-up ended turns (`turn_input`), older than any real one. */
export function markHanded(
  agentService: AgentService,
  assignment: string,
  eventId: string,
  times = 1
) {
  const at = clock().toISOString();
  for (let i = 0; i < times; i += 1) {
    const turn = seeding(agentService.db).run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values ((select min(0, coalesce(min(id), 0)) - 1 from turn), 'agt_test', ?1, 'event', ?2, ?2, ?2, 'waited')",
      [assignment, at]
    ).lastInsertRowid;
    seeding(agentService.db).run(
      "insert into turn_input (turn_id, source, ref, handed_at, applied_at) select ?1, 'event', event_id || '@' || received_at, ?2, ?2 from event where assignment_id = ?3 and event_id = ?4",
      [turn, at, assignment, eventId]
    );
  }
}

/** The assignment row agent `id` works on (each test agent has one): what the registered agent tools take. */
export function on(agentService: AgentService, id: string) {
  const s = currentAssignmentOf(agentService.db, id);
  if (!s) {
    throw new Error(`${id} holds no assignment`);
  }
  return s;
}

/** The assignment agent `id` works on (each test agent has one). */
export const asgOf = (agentService: AgentService, id: string) =>
  currentAssignmentOf(agentService.db, id)?.id ?? "";

/** Assignment `s` past a first card, asked and answered yes, so a test's own card is a later one; returns its id. Call it outside `withMatters`: the card rides on a made-up matter holding the assignment's anchors. */
export async function pastFirstRequest(
  agentService: AgentService,
  s: ReturnType<typeof on>
) {
  const steps = agentService.db
    .query<{ step: string }, [string]>(
      "select step from anchor where assignment_id = ?"
    )
    .all(s.id)
    .map((a) => a.step);
  let mockMatters: ReturnType<typeof matterView>[] = [];
  if (s.matter_id !== null && s.matter_id !== "") {
    mockMatters = [
      matterView(s.matter_id, steps.length ? steps : [`obs_${s.matter_id}`]),
    ];
  } else if (steps.length > 0) {
    mockMatters = [matterView(`mat_first_${s.id}`, steps)];
  }
  const { id } = await withMatters(mockMatters, () =>
    submitAgentRequest(agentService, s, {
      ...ownerRequestFields("yes"),
      context: "A made-up first card.",
      deadline: ahead(24 * HOUR),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Go ahead?",
      title: "a test card",
    })
  );
  await answerSubmittedRequest(id, ["yes"]);
  return id;
}

/** A new agent on a made-up matter, its first turn launched. */
export async function started(agentService: AgentService, step: string) {
  const id = register(agentService, {
    brief: "Test brief: watch the repair",
    folder: tmpdir(),
    matter: step,
    runtime: "fake",
  });
  await wakeDue(agentService);
  return id;
}

/** A made-up open matter holding `steps` (each a to-do at `at`), as the matter book gives it. */
export const matterView = (
  id: string,
  steps: string[],
  at = "2026-11-18T08:00:00.000Z"
): MatterView => ({
  areas: [],
  goal: { at, by: "life", text: `Goal of ${id}` },
  hasOwnOpenStep: true,
  id,
  important: false,
  lifecycle: "open",
  name: `Matter ${id}`,
  nextStep: { at, by: "life", kind: "do", text: `Next step of ${id}` },
  openSteps: [],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: steps.map((ref) => ({
    at,
    day: at.slice(0, 10),
    kind: "to_do",
    quote: "",
    ref,
    text: `Step ${ref}`,
  })),
  waitingOn: [],
  with: [],
});

/** Runs `f` while the matter book holds `views` (`readMatterBook`). */
export async function withMatters<T>(views: MatterView[], f: () => Promise<T>) {
  const matters = await import("../../memory/matters/matters");
  const book = spyOn(matters, "readMatterBook").mockResolvedValue(views);
  try {
    return await f();
  } finally {
    book.mockRestore();
  }
}

/** His own to-do `id`, said today: a made-up observation. */
export const toDo = (id: string, quote: string): Observation => ({
  area: null,
  at: clock().toISOString(),
  confidence: 0.9,
  date: dayNow(),
  id,
  importance: TOP_AT,
  madeBy: {
    engine: "claude",
    model: "test",
    prompt: "test",
    run: "test",
    unitHash: "h",
  },
  quote,
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: `m-${id}` },
  speaker: OWNER,
  subjects: [],
  text: quote,
  type: "to_do",
  tz: "UTC",
  unit: `unit_${id.slice(4)}`,
  validFrom: null,
  validTo: null,
  when: null,
});

interface BookLine {
  id: string;
  projects?: string[];
  steps: string[];
}

/**
 * Runs `f` over the real matter book made of `observations` and, when given, matter lines each holding `steps` (its id
 * `id`); the observations written to the test's memory, only the live units' read faked. Cleans every file it wrote.
 */
export async function withBook(
  observations: Observation[],
  lines: BookLine | BookLine[] | null,
  f: () => Promise<void>
) {
  const at = clock().toISOString();
  seedMatterEvents(
    [lines ?? []].flat().map((line) => ({
      at,
      delivery: "offer",
      evidence: "strong",
      goal: "The plumber is paid",
      id: line.id,
      impact: "medium",
      matterKey: "pay-the-plumber",
      nextStep: { kind: "do", text: "Pay the plumber" },
      primary: { at, ref: "msg:whatsapp|plumber" },
      projects: line.projects ?? [],
      steps: line.steps.map((ref) => ({ kind: "to_do" as const, ref })),
      title: "Pay the plumber",
    }))
  );
  mkdirSync(OBSERVATIONS, { recursive: true });
  await mkdir(UNITS, { recursive: true });
  for (const o of observations) {
    appendFileSync(
      join(OBSERVATIONS, `${o.date.slice(0, 7)}.jsonl`),
      `${JSON.stringify(o)}\n`
    );
  }
  const byUnit = new Map(observations.map((o) => [o.unit, o]));
  await Promise.all(
    [...byUnit.values()].map((o) =>
      appendFile(
        join(UNITS, `${o.date}.jsonl`),
        `${JSON.stringify(
          unit({ date: o.date, end: o.at, id: o.unit, start: o.at })
        )}\n`
      )
    )
  );
  const live = spyOn(readUnitsModule, "readLiveUnits").mockResolvedValue(
    new Set(observations.map((o) => o.unit))
  );
  try {
    await f();
  } finally {
    live.mockRestore();
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    await rm(UNITS, { force: true, recursive: true });
    rmSync(MATTER_LOG, { force: true });
    rmSync(CORRECTIONS, { force: true });
  }
}

/** On agent service `t`, asks the main session `words` (or a whole ask), then plays the session: `play` (its updates) and its run's end. */
export async function askedOf(
  t: ReturnType<typeof setup>,
  words: string | MainSessionAsk,
  play: (ref: string) => unknown,
  key?: string
) {
  const before = t.fake.said.length;
  const lines: MainSessionLine[] = [];
  const answer = askLife(
    t.agentService,
    typeof words === "string" ? { key, words } : words,
    (l) => {
      lines.push(l);
    }
  );
  // Let the ask reach the runtime (covers async screen-name lookup up to NAME_WAIT_MS).
  for (let i = 0; i < 100 && t.fake.said.length === before; i += 1) {
    await Bun.sleep(5);
  }
  const ref = t.fake.said.at(-1)?.ref ?? "";
  await play(ref);
  t.fake.exit(ref, true, {
    usage: {
      billedUsd: 0.002,
      contextFirst: 10,
      contextLast: 20,
      tokensCached: 1,
      tokensIn: 2,
      tokensOut: 3,
    },
  });
  return { answer: await answer, lines, ref };
}

/** On `agentService`, agent `id` sends one MCP request (`rpc`, its method and params) to its agent tool server's `path`; the response text. */
export async function agentToolRpcOf(
  agentService: AgentService,
  path: "mcp" | "reads",
  id: string,
  rpc: { method: string; params?: object },
  power: AgentPower = "full"
) {
  const existing = power === "full" ? openTurn(agentService.db, id) : undefined;
  let token = existing
    ? activeTurnCredentialOf(agentService.db, existing.id)?.key
    : undefined;
  let syntheticTurnId: number | undefined;
  let syntheticAssignmentId: string | undefined;
  if (typeof token !== "string" || token === "") {
    let s = currentAssignmentOf(agentService.db, id);
    if (!s) {
      syntheticAssignmentId = `asg_rpc_${crypto.randomUUID().slice(0, 8)}`;
      const at = clock().toISOString();
      seeding(agentService.db).run(
        "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values (?, ?, ?, 'owner', ?)",
        [syntheticAssignmentId, id, at, iso(clock().getTime() + HOUR)]
      );
      s = currentAssignmentOf(agentService.db, id);
    }
    const turnId =
      existing?.id ??
      Number(
        seeding(agentService.db).run(
          "insert into turn (agent_id, assignment_id, matter_id, cause, started_at) values (?, ?, ?, 'test_rpc', ?)",
          [id, s?.id ?? "", s?.matter_id ?? null, clock().toISOString()]
        ).lastInsertRowid
      );
    syntheticTurnId = existing ? undefined : turnId;
    token = issueTurnCredential(agentService.db, {
      agentId: id,
      assignmentId: s?.id ?? "",
      power,
      subjectId: s?.matter_id ?? null,
      turnId,
    }).key;
  }
  try {
    const res = await agentToolRequestHandler(agentService)(
      new Request(`http://127.0.0.1/${path}/${id}`, {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", ...rpc }),
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${agentToolConnectionOf(id, token).key}`,
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    return await res.text();
  } finally {
    if (syntheticTurnId !== undefined) {
      revokeTurnCredential(agentService.db, syntheticTurnId);
      seeding(agentService.db).run("delete from turn where id = ?", [
        syntheticTurnId,
      ]);
    }
    if (syntheticAssignmentId !== undefined) {
      seeding(agentService.db).run("delete from assignment where id = ?", [
        syntheticAssignmentId,
      ]);
    }
  }
}

/** Hands `words` from his thread to `assignment` as the main session's hand-over does, received at once and read, unless `isUnread`; the told ask's id and entry. `key`: a tapped answer's; `pressId`: a pendant press's. */
export async function handWords(
  agentService: AgentService,
  assignment: string,
  words: string,
  {
    isUnread = false,
    key,
    pressId,
  }: { isUnread?: boolean; key?: string; pressId?: string } = {}
): Promise<{ ask: string; entry: number }> {
  const entry = openEntry(agentService.db, {
    words,
    ...(key !== undefined && { key }),
    ...(pressId !== undefined && {
      press: { at: clock().toISOString(), id: pressId, turns: [] },
    }),
  });
  const ask = tellAssignment(agentService, assignment, words, {
    entry,
    kind: "other",
    ref: `test-hand:${assignment}:${entry}:${crypto.randomUUID()}`,
  });
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  if (!isUnread) {
    seeding(agentService.db).run(
      "update event set consumed_at = received_at where event_id = ?",
      [ask]
    );
  }
  return { ask, entry };
}

const McpSseResult = z.object({ result: z.unknown().optional() });
const McpTextContent = z.object({
  content: z.array(z.object({ text: z.string() })).min(1),
});
const McpListedToolShape = z.object({
  annotations: z.object({ readOnlyHint: z.boolean() }),
  description: z.string(),
  inputSchema: z
    .object({ properties: z.record(z.string(), z.unknown()).optional() })
    .optional(),
  name: z.string(),
});
type McpListedTool = z.infer<typeof McpListedToolShape>;
const McpToolList = z.object({
  tools: z.array(
    z.custom<McpListedTool>((v) => McpListedToolShape.safeParse(v).success)
  ),
});

/** The result of an MCP response's `data:` line. */
export const resultOf = (text: string): unknown =>
  McpSseResult.parse(
    JSON.parse(
      text
        .split("\n")
        .find((l) => l.startsWith("data:"))
        ?.slice(5) ?? "{}"
    )
  ).result;

/** On agent service `t`, agent `id` calls registered agent tool `name` with `args`; the call's response text. */
export const callAgentToolOf = (
  t: ReturnType<typeof setup>,
  id: string,
  name: string,
  args: unknown
) =>
  agentToolRpcOf(t.agentService, "mcp", id, {
    method: "tools/call",
    params: { arguments: args, name },
  });

/** What agent `id`'s `fetch(ref)` answers on the reads beside its agent tool server (`/reads/<agt_…>`). */
export const fetchAtReadsOf = async (
  agentService: AgentService,
  id: string,
  ref: string,
  power: AgentPower = "full"
): Promise<string> =>
  McpTextContent.parse(
    resultOf(
      await agentToolRpcOf(
        agentService,
        "reads",
        id,
        {
          method: "tools/call",
          params: { arguments: { id: ref }, name: "fetch" },
        },
        power
      )
    )
  ).content[0]?.text ?? "";

/** What agent `id`'s agent tool server lists (`tools/list`): the tools of its role, each as a client reads it. */
export const listAgentTools = async (
  agentService: AgentService,
  id: string,
  power: AgentPower = "full"
) =>
  McpToolList.parse(
    resultOf(
      await agentToolRpcOf(
        agentService,
        "mcp",
        id,
        { method: "tools/list" },
        power
      )
    )
  ).tools;

/** A reply as the phone gets it: its Markdown, no acts or refs unless given. */
export const reply = (text: string, more: Record<string, unknown> = {}) => ({
  acts: [],
  entry: expect.any(Number) as unknown,
  kind: "reply" as const,
  refs: [],
  text,
  ...more,
});

/** One registered worker on a fresh fake runtime, with its initial assignment. */
export const setupWorker = (): {
  agent: string;
  agentService: AgentService;
} => {
  const { agentService } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  return { agent, agentService };
};
