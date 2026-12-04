// Proof of concept: not part of Life (README.md). Where he steps in: what the watcher logs to `step-ins.jsonl`.

import { Database } from "bun:sqlite";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

/** One time he stepped in: his own message in a session, his answer (or a lapse, a withdrawal) to a card, or his hold on a matter a session owns. */
export type StepIn =
  | { at: string; kind: "typed"; text: string; thread: string; title: string }
  | {
      at: string;
      card: string;
      data: Record<string, unknown>;
      kind: string;
      thread?: string;
    }
  | {
      at: string;
      kind: "took" | "handed_back";
      matter: string;
      threads: string[];
    };

export const logStepIns = (dir: string, steps: StepIn[]) =>
  steps.length > 0 &&
  appendFileSync(
    join(dir, "step-ins.jsonl"),
    steps.map((s) => `${JSON.stringify(s)}\n`).join("")
  );

/** His own messages (T3's `createdBy` user: typed in T3's app, web or phone, never a CLI send) in this POC's sessions (its project, titled "Life: …"), after `since`. */
export function readHisMessages(store: string, project: string, since: string) {
  const db = new Database(`file:${store}?mode=ro`, { readonly: true });
  try {
    return db
      .query<Extract<StepIn, { kind: "typed" }>, [string, string]>(
        "select m.created_at as at, 'typed' as kind, json_extract(m.payload_json, '$.text') as text, m.thread_id as thread, t.title from orchestration_v2_projection_messages m join orchestration_v2_projection_threads t on t.thread_id = m.thread_id where t.project_id = ? and t.title like 'Life:%' and m.role = 'user' and json_extract(m.payload_json, '$.createdBy') = 'user' and m.created_at > ? order by m.created_at"
      )
      .all(project, since);
  } finally {
    db.close();
  }
}

/** His holds that began or ended on the matters sessions own (`now`: matter → since when he holds it, or none). */
export function holdChangesOf(
  held: Record<string, string>,
  now: Record<string, string | undefined>,
  threadsOf: (matter: string) => string[],
  at: string
): StepIn[] {
  const steps: StepIn[] = [];
  for (const [matter, since] of Object.entries(now)) {
    const before = held[matter];
    if (since && since !== before) {
      steps.push({
        at: since,
        kind: "took",
        matter,
        threads: threadsOf(matter),
      });
      held[matter] = since;
    } else if (!since && before) {
      steps.push({
        at,
        kind: "handed_back",
        matter,
        threads: threadsOf(matter),
      });
      delete held[matter];
    }
  }
  return steps;
}
/** His step-ins per day and kind. */
export const stepInsSummaryOf = (steps: StepIn[]) =>
  Object.entries(
    Object.groupBy(steps, (s) => `${s.at.slice(0, 10)}  ${s.kind}`)
  ).map(([key, ss]) => `${key}  ${ss?.length} step-ins`);
