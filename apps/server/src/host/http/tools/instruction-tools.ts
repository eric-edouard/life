import { z } from "zod";
import { applyInstruction } from "../../../memory/ledger/apply-instruction";
import { InstructionRequest } from "../../../memory/ledger/instructions";
import { matterOpsOf } from "../../../memory/matters/matter-catch";
import { readInstructionsView } from "../../../memory/reads/instructions-view";
import { recordToldLife } from "../../../memory/units/record-told-life";
import { enabledSources } from "../../../memory/units/sources";
import { TellLife } from "../../../memory/units/told-life";
import { hostObserverReaders } from "../../matters/observer-readers";
import { connectorTool } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His instructions (`memory/ledger/instructions.ts`): how he wants Life to behave, read grouped by scope
// (`read_instructions`, the connector's and the main session's), and written by his word through `applyInstruction`
// (`apply_owner_instruction`: his token, his tap on the screen included, or the main session on his words). Deleting one is
// `delete_from_memory` on its `ins_…` id.

export const READ_INSTRUCTIONS = connectorTool({
  access: "read",
  input: z.object({
    history: z
      .boolean()
      .optional()
      .describe("Also the lines replaced or ended, newest first"),
    query: z
      .string()
      .max(200)
      .optional()
      .describe("Only lines whose scope's name or words hold this"),
  }),
  name: "read_instructions",
  paged: "history",
  pagesInRun: true,
  run: (q, caller) => readInstructionsView(q, undefined, caller.page),
  says: [
    "How he told Life to behave, in force now, grouped by scope (JSON); `history` adds the lines replaced or ended.",
    "How he told Life to behave, in force now (JSON `groups`: Everything, People and organizations, Projects, Matters, Chats, an empty one left out). Each line: `id`, `scope` and its `name`, `label` (its effect as he reads it; none: Life follows his words), `text`, `said` (his words), `at`, `until`, `via` (`tap`: set on his screen), `deciding` (it holds on its scope), `overriddenFor` (narrower scopes where a later line holds instead). `history`: the lines replaced (`replacedBy`) or ended. " +
      "`effects`: every effect he can pick, each `{effect, label}`. `defaults`: his two defaults on Everything as Settings draws them, each `{family, section (Settings' section that leads with it), label, caption, info, choices: [{effect, label}] (one `effect: null`, its default: no line), effect (his pick now; null: the default), line (its id)}`; " +
      "a pick writes `apply_owner_instruction` on `all` replacing `line`, the null one ends `line` (`until` now). Change one with `apply_owner_instruction`; delete one with `delete_from_memory` on its id.",
  ],
  surfaces: ["connector", "reads"],
  versioned: true,
});

/** His instruction kept and applied (`applyInstruction`): his token's (his tap: `via` `tap`), or the main session's on his words. */
export const RECORD_INSTRUCTION = sharedWrite({
  // Undone by a line that replaces or ends it, a matter it closed by his Undo: not destructive.
  access: "reversible",
  agentTool: { omit: ["via"] },
  allowedAgentRoles: ["main"],
  input: InstructionRequest,
  isHisOnly: true,
  name: "apply_owner_instruction",
  run: async ({ said, ...r }, caller) => {
    if (r.via === "tap") {
      writeAuthorizationOf(caller);
    }
    const done = await applyInstruction(
      { ...r, said: caller.hisWords(said) },
      matterOpsOf(hostObserverReaders())
    );
    caller.acted({ kind: "done" });
    return done;
  },
  says: [
    "On his word: how Life should behave from now on, on a `scope`; `replaces` corrects one, `until` now ends it.",
    [
      "How he wants Life to behave from now on. `scope`: `all`, or `person:<id>`, `project:<id>`, `matter:<id>` or `channel:<source or chat key>`; `text`: the instruction as Life holds it, one or two lines; `effect`, when code enforces it: `quiet` or `interrupt` (pushes), `batch` (held to set moments), `later` (what Later means), `drafts` or `no-drafts`, a mode, what Life may do there unasked:",
      "`handle` (the next step its powers allow; the default), `prepare` (stops at a draft or the facts he needs), `tell` (tells him what he asked, once) or `out` (nothing unasked), `intention`, `style` (how Life talks to him), `sensitive` (a subject never brought up), `budget`, `suppress` (do not create matters or interrupt about this topic), `catch` (always catch and surface this topic in matters), `offer` or `private` (whether a matter in scope reaches his inbox and the hand-out",
      'or stays quiet), `high-impact` or `low-impact` (its importance in scope; low keeps it quiet), `direct` (his "answer their messages directly": in scope, each message wakes its agent at once and its cards and matters reach him at once; sends still only as a card he answers) or `no-direct` (his "not this one" under a broader `direct`; his "slow down" or "stop" on a `direct` line is `replaces` of it); `until`, when it ends (ISO, or `"now"` to end it on Life\'s clock); `replaces`, the id of one it corrects. A',
      "`suppress` or `out` closes at once every open matter it covers; a `catch` re-reads his last 14 days of chats and mail in its scope, in the background. The connector's verified phone only: `via` `tap`, made on his screen. Returns the line kept and the matters it closed: tell him both; his Undo reopens a matter (never closed by this rule again) or replaces the line; an override's Undo (replacing or deleting it) gives back Life's own reading at once.",
    ].join(" "),
  ],
});

export const INSTRUCTION_TOOLS = [READ_INSTRUCTIONS];

// What he tells Life in a chat, only while the `told-life` source is on: off, nothing would read it.
export const TELL_LIFE = sharedWrite({
  access: "reversible",
  allowedAgentRoles: ["main"],
  input: TellLife,
  isHisOnly: true,
  isOffered: () => enabledSources().some((s) => s.toldLife),
  name: "save_owner_words_to_memory",
  run: ({ asked, said }, caller) => {
    recordToldLife(caller.hisWords(said), asked);
    caller.acted({ kind: "done" });
    return Promise.resolve("Kept: Life reads it at the night's run.");
  },
  says: 'Keep what the owner tells Life, only when he asked it to remember ("remember that…", an interview he asked for): `said`, his own words, verbatim, never a summary, and `asked`, the question he answered, if any. Life reads it with the rest of his day, at the night\'s run.',
});
