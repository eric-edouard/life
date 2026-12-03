import { clock } from "../core/clock";
import { isListed, stands } from "../records/ledger-entry";
import { decisionsNow } from "./decisions";
import { type Deletions, isGone } from "./deletions";
import { readInstructions } from "./instructions";
import { deletionsNow, readLedger } from "./memory-files";
import { clip } from "./units";

// The action log (after Nod's `usage_get`): what Life did on the owner's word, each act with the words of his that
// allowed it, newest first. Read from the records each act already keeps, never stored again: the ledger's (a to-do
// item changed, an ask handed to the desk, with his words quoted), his instructions (with his words), and his cards'
// answers that acted (a draft sent, a calendar event written, an Apify run started). What he deleted is left out.

/** One act: when, what kind, what it did, the words or answer of his that allowed it, and its record's id. */
export interface Act {
  act: string;
  allowedBy: string;
  at: string;
  ref: string;
  what: string;
}

const MAX_WHAT = 300;

/** The acts of the ledger: each listed line that stands and quotes his words, unless the words it quotes were deleted. */
const ledgerActs = (deleted: Deletions): Act[] =>
  readLedger().flatMap((e) =>
    isListed(e) &&
    stands(e) &&
    e.instruction &&
    !isGone(e.instruction.ref, deleted)
      ? [
          {
            act:
              e.kind === "ask" || e.kind === "auto_add"
                ? e.kind
                : `todo ${e.kind}`,
            allowedBy: e.instruction.quote,
            at: e.at,
            ref: e.id,
            what: clip(e.why, MAX_WHAT),
          },
        ]
      : []
  );

/** Each instruction he gave, as Life recorded it. */
const instructionActs = (): Act[] =>
  readInstructions().map((i) => ({
    act: "instruction",
    allowedBy: i.said,
    at: i.at,
    ref: i.id,
    what: clip(`${i.effect ?? "rule"} on ${i.scope}: ${i.text}`, MAX_WHAT),
  }));

/** What his answers to cards did outside Life: each draft sent, each calendar event written, each Apify run started. */
const cardActs = (): Act[] =>
  decisionsNow().flatMap((d) => {
    if (!d.answer) {
      return [];
    }
    const picked = d.answer.options.map(
      (id) => d.options.find((o) => o.id === id)?.label ?? id
    );
    const allowedBy = `his answer ${picked.map((l) => `"${l}"`).join(", ") || "in words"} to "${d.question}"${d.answer.note ? `: ${d.answer.note}` : ""}`;
    const sent = d.sends.flatMap((s) =>
      s.kind === "sent"
        ? [
            {
              act: "sent",
              at: s.at,
              what: `to ${d.drafts[s.draftIndex ?? 0]?.to ?? "?"}: ${d.drafts[s.draftIndex ?? 0]?.text ?? "(a file)"}`,
            },
          ]
        : []
    );
    const added =
      d.added && !d.added.error
        ? [{ act: "calendar event", at: d.added.at, what: d.title }]
        : [];
    const ran =
      d.ran && !d.ran.error
        ? [{ act: "apify run", at: d.ran.at, what: d.title }]
        : [];
    return [...sent, ...added, ...ran].map((a) => ({
      ...a,
      allowedBy: clip(allowedBy, MAX_WHAT),
      ref: d.id,
      what: clip(a.what, MAX_WHAT),
    }));
  });

/**
 * The action log, newest first: at most `limit` acts before `before` (an instant, ISO; default now), and whether older
 * ones remain (`more`: read on with `before` the last one's `at`).
 */
export function readActionLog(q: { before?: string; limit?: number } = {}) {
  const before = q.before ?? clock().toISOString();
  const limit = q.limit ?? 50;
  const deleted = deletionsNow();
  const acts = [...ledgerActs(deleted), ...instructionActs(), ...cardActs()]
    .filter((a) => a.at < before && !isGone(a.ref, deleted))
    .sort((a, b) => b.at.localeCompare(a.at));
  return { acts: acts.slice(0, limit), more: acts.length > limit };
}
