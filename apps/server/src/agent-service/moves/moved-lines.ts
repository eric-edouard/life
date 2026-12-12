import { existsSync, statSync } from "node:fs";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  openAssignmentsOf,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import type { MoveRow } from "../../agent-service-reads/move-read";
import {
  parkedBeforeOf,
  runtimeWordOf,
  shortNameOf,
  unfinishedMoves,
} from "../../agent-service-reads/move-read";
import { asDataOf } from "../../core/data-tag";
import type { Exchange } from "../../core/session-exchanges";
import { briefText } from "../../models/prompt-parts";
import { AGENT_CONTEXT_TOKENS } from "../runtimes/contract";
import { runtimeFor } from "../runtimes/runtime-fallback";
import { keepOutAtOf } from "../runtimes/tool-results";
import type { AgentService } from "../store/agent-service-writes";

// What a move's or a return's new holder is told (`agent-moves.ts` runs the move): its lines and the delta read from
// the session it leaves.

/** The characters a move's delta may fill: as much as a tool result read whole in an agent's window (`keepOutAtOf`). */
export const MOVE_DELTA_CHARS = keepOutAtOf(AGENT_CONTEXT_TOKENS);

/** The newest of `lines` within `chars`, in their order. Pure. */
function newestWithin(lines: readonly string[], chars: number) {
  const kept: string[] = [];
  let size = 0;
  for (const l of lines.toReversed()) {
    size += l.length + 1;
    if (size > chars) {
      break;
    }
    kept.unshift(l);
  }
  return kept;
}

/**
 * A move's delta from `exchanges`, within `chars` (`MOVE_DELTA_CHARS`): the files they changed and the commands they ran
 * (each with its newest run's outcome and failing test paths, after Cindy's delta handoff), the newest of each within a
 * quarter, then the newest exchanges within what is left. Pure.
 */
export function deltaTextOf(exchanges: readonly Exchange[], chars: number) {
  // The newest line of each key, in the order of their newest.
  const newestUnique = (xs: [key: string, line: string][]) => {
    const seen = new Set<string>();
    return newestWithin(
      xs
        .toReversed()
        .filter(([key]) => !seen.has(key) && Boolean(seen.add(key)))
        .toReversed()
        .map(([, line]) => `- ${line}`),
      chars / 4
    );
  };
  const files = newestUnique(
    exchanges.flatMap((e) =>
      (e.files ?? []).map((f): [string, string] => [f, f])
    )
  );
  const commands = newestUnique(
    exchanges.flatMap(({ command, failing, outcome }): [string, string][] =>
      command
        ? [
            [
              command,
              `${command}${outcome ? ` → ${outcome}` : ""}${failing ? ` (failing: ${failing.join(", ")})` : ""}`,
            ],
          ]
        : []
    )
  );
  const head = [
    ...(files.length ? ["Files it changed:", ...files] : []),
    ...(commands.length ? ["Commands it ran:", ...commands] : []),
  ];
  const lines = exchanges.map((e) => `${e.at} ${e.kind}: ${e.text}`);
  const kept = newestWithin(lines, chars - head.join("\n").length);
  return {
    isWhole: kept.length === lines.length,
    text: [...head, ...kept].join("\n"),
  };
}

/** When assignment `s`'s notes were last written (`replace_matter_work_notes`), as ms; none before any. */
const notesWrittenAt = (s: AssignmentRow) => {
  const path = resolveNotesPath(s.notes_path);
  return path && existsSync(path) ? statSync(path).mtimeMs : 0;
};

/** The windows of assignment `s`'s turns on session `ref` (a matter move carries only its own matter's work from the old agent's session). */
const turnWindowsOf = (db: AgentService["db"], s: string, ref: string) =>
  db
    .query<{ begun_at: string; ended_at: string | null }, [string, string]>(
      "select begun_at, ended_at from turn where assignment_id = ? and session = ? and begun_at is not null"
    )
    .all(s, ref)
    .map((t) => ({
      from: Date.parse(t.begun_at),
      to: t.ended_at ? Date.parse(t.ended_at) : Number.POSITIVE_INFINITY,
    }));

/**
 * The delta for assignment `s` of session `from` (after Cindy's delta handoff; it replaced the old agent's notes turn,
 * 3 Dec 2026): its exchanges since the notes were last written (a whole agent's: the oldest of its open assignments')
 * and since the receiving session last spoke (a parked session a switch back reopens), on a matter move (`isMatter`)
 * only within that matter's turns; its files and commands, then the newest of it, within the receiving runtime's
 * share (`deltaTextOf`, `MOVE_DELTA_CHARS`), as data. Read by code from the session's own file (`Runtime.readExchanges`),
 * no model; none when nothing is new or the file can't be read.
 */
const EXCHANGE_PAGE_LINES = 2000;

async function deltaOf(
  agentService: AgentService,
  from: { agent: string; isMatter: boolean; ref: string; runtime: string },
  s: AssignmentRow,
  to: AgentRow
) {
  const read = async (r: string, session: string | null) =>
    session
      ? ((await runtimeFor(agentService, r)
          ?.readExchanges(session, { limit: EXCHANGE_PAGE_LINES })
          .catch(() => [])) ?? [])
      : [];
  // A switch back reopens a parked session: it knows the work up to when it last spoke.
  const heard = from.isMatter
    ? undefined
    : (await read(to.runtime, to.session)).at(-1)?.at;
  // A whole agent carries every open assignment: its delta starts at the oldest of their notes.
  const notesAt = from.isMatter
    ? notesWrittenAt(s)
    : Math.min(
        notesWrittenAt(s),
        ...openAssignmentsOf(agentService.db, from.agent).map(notesWrittenAt)
      );
  const since = Math.max(notesAt, heard ? Date.parse(heard) : 0);
  const windows = from.isMatter
    ? turnWindowsOf(agentService.db, s.id, from.ref)
    : null;
  const exchanges = (await read(from.runtime, from.ref)).filter((e) => {
    const at = Date.parse(e.at);
    return (
      at > since &&
      (!windows || windows.some((w) => at >= w.from && at <= w.to))
    );
  });
  if (!exchanges.length) {
    return [];
  }
  const { isWhole, text } = deltaTextOf(exchanges, MOVE_DELTA_CHARS);
  return [
    `What its last session did since those notes (${isWhole ? "its newest session page" : "the newest of its session page"}: the files it changed, the commands it ran, what it was told, what it said, what it did), read from that session:`,
    asDataOf("move_delta", text),
  ];
}

/** Move `m`'s delta for assignment `s` (`deltaOf`): a matter move's from the old agent's session, a switch's from the session it parked. */
function moveDeltaOf(
  agentService: AgentService,
  m: MoveRow,
  s: AssignmentRow,
  to: AgentRow
) {
  const from = agentOf(agentService.db, m.agent_id);
  const runtime = m.assignment_id ? from?.runtime : m.from_runtime;
  const ref = m.assignment_id ? from?.session : m.from_session;
  return ref && runtime
    ? deltaOf(
        agentService,
        { agent: m.agent_id, isMatter: Boolean(m.assignment_id), ref, runtime },
        s,
        to
      )
    : Promise.resolve([]);
}

/**
 * One line an agent is told of a move (`prompts/move-lines.v1.md`): its part, `link` (a session's) joined when there is
 * one through `linkPart`. Every move's and return's last line is `workspaceFirst`: where it works in files, what is there
 * beats what it was told (Cindy's handoff).
 */
const moveLineOf = (
  part: string,
  fills: Record<string, string>,
  link?: string | null,
  linkPart = "lastSession"
) =>
  briefText("move-lines.v1", link ? [part, linkPart] : [part], {
    ...fills,
    ...(link ? { link } : {}),
  });

/**
 * What agent `to`'s first turn back on its home runtime after the fallback is told (`returnFromFallbacks`): which
 * runtime ran it meanwhile (unless that is its runtime now: a second fallback), that session's link and its delta
 * (`deltaOf`); none on any other turn.
 */
async function returnedLinesOf(
  agentService: AgentService,
  s: AssignmentRow,
  to: AgentRow
) {
  const parked = to.session ? null : parkedBeforeOf(agentService.db, to.id);
  if (!parked) {
    return [];
  }
  // A second fallback parks a session on the runtime it runs on now: no "back on it" line, only the delta.
  return [
    ...(parked.runtime === to.runtime
      ? []
      : [
          moveLineOf(
            "backHome",
            {
              from: runtimeWordOf(parked.runtime),
              runtime: runtimeWordOf(to.runtime),
            },
            parked.link
          ),
        ]),
    ...(await deltaOf(
      agentService,
      {
        agent: to.id,
        isMatter: false,
        ref: parked.ref,
        runtime: parked.runtime,
      },
      s,
      to
    )),
    moveLineOf("workspaceFirst", {}),
  ];
}

/** What holder `to`'s turn on assignment `s` is told of a move or a return: move `ask`'s handover (`moveDeltaOf`) while its first turn hasn't begun, else the first turn back from the fallback (`returnedLinesOf`). */
export async function movedLinesOf(
  agentService: AgentService,
  ask: string | null,
  s: AssignmentRow,
  to: AgentRow
) {
  const { db } = agentService;
  if (!ask) {
    return await returnedLinesOf(agentService, s, to);
  }
  const m = unfinishedMoves(db).find((x) => x.ask === ask);
  const from = m && agentOf(db, m.agent_id);
  if (!(m && from)) {
    return [];
  }
  const line = m.assignment_id
    ? moveLineOf(
        "moved",
        { from: shortNameOf(from), runtime: runtimeWordOf(from.runtime) },
        from.link,
        "movedLink"
      )
    : moveLineOf(
        "runtimeSwitched",
        {
          from: runtimeWordOf(m.from_runtime ?? ""),
          runtime: runtimeWordOf(m.to_runtime ?? ""),
        },
        m.from_link
      );
  return [
    line,
    ...(await moveDeltaOf(agentService, m, s, to)),
    moveLineOf("workspaceFirst", {}),
  ];
}

/** A matter move's new holder's brief: the agent it moved from, `from`, and the matter's `name`. */
export const movedBriefOf = (from: string, name: string) =>
  moveLineOf("movedBrief", { from, name });
