import { z } from "zod";

import { notDone } from "../../../core/refused";
import type { SendOnScheduleTarget } from "../../../memory/matters/instructions";
import {
  InstructionRequest,
  readInstructions,
  refuseSendControl,
} from "../../../memory/matters/instructions";
import { matterOpsOf } from "../../../memory/matters/matter-controls";
import { applyInstruction } from "../../../memory/matters/matter-direct";
import {
  changeLearnedSkill,
  SkillChange,
} from "../../../memory/observer/learn-skills-writer";
import { resolveStandingChatTarget } from "../../../memory/owner-requests/requests-for-owner";
import {
  readInstructionsView,
  readLearnedSkillsCatalog,
  readSkillDetail,
} from "../../../memory/reads/memory-holdings";
import { enabledSources } from "../../../memory/units/sources";
import { recordToldLife } from "../../../memory/units/unit-writer";
import {
  SaveOwnerWordsToMemoryInput,
  savedLineRefOf,
} from "../../../memory/units/units";
import { LearnedSkillId } from "../../../records/learned-skill";
import { isOwnersApp } from "../../connector/tool-call";
import { hostObserverReaders } from "../../matters/observer-readers";
import { connectorTool } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His instructions (`memory/matters/instructions.ts`): how he wants Life to behave, read grouped by scope
// (`read_instructions`, the connector's and the main session's), and written by his word through `applyInstruction`
// (`apply_owner_instruction`: his token, his tap on the screen included, or the main session on his words). Deleting one is
// `delete_from_memory` on its `ins_…` id.

export const READ_INSTRUCTIONS = connectorTool({
  access: "read",
  input: z.object({
    skill: LearnedSkillId.optional().describe(
      "Read a learned suggestion from the current catalog. It never grants permission."
    ),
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
  run: async ({ skill, ...q }, caller) => {
    if (skill === undefined) {
      const view = await readInstructionsView(q, undefined, caller.page);
      if (
        !isOwnersApp(caller) ||
        q.history !== true ||
        (q.query !== undefined && q.query !== "")
      ) {
        return view;
      }
      try {
        const skills = readLearnedSkillsCatalog()
          .filter((s) => s.status !== "retired")
          .map(
            ({ id, description, at, reason, text, status, refs, scope }) => ({
              id,
              description,
              at,
              reason,
              text,
              status,
              refs,
              scope,
            })
          );
        return skills.length ? { ...view, skills } : view;
      } catch {
        return view;
      }
    }
    const allowed =
      caller.can.isHisRead || caller.server.isMainSession === true;
    return { suggestion: allowed ? (readSkillDetail(skill) ?? null) : null };
  },
  says: [
    "How {{owner}} told Life to behave, in force now, grouped by scope (JSON); `history` adds the lines replaced or ended.",
    "How {{owner}} told Life to behave, in force now (JSON `groups` by what a code effect is about: Everything (words alone too), People and organizations, Projects, Matters, Chats, an empty one left out). " +
      "Each line: `id`, `scope` ({{owner}}'s words), `about` and its `name` (a code effect's subject), `effect`, `label` (its effect as {{owner}} reads it; none: Life follows {{owner}}'s words), `text`, `understood` (how Life understood it, when recorded), `said` ({{owner}}'s words), `at`, `until`, `via` (`tap`: set on {{owner}}'s screen), " +
      "`deciding` (it holds on its scope), `overriddenFor` (narrower scopes where a later line holds instead). `history`: the lines replaced (`replacedBy`) or ended. `restoreTarget` is the latest version to replace on restore, absent if unsafe. " +
      "`preferences`: each editable text on how Life speaks (personality, format) and when it asks first (approvals), with its scope, defaultText, current wording and active line ID if customized. " +
      "`effects`: every effect {{owner}} can pick, each `{effect, label}`. `defaults`: {{owner}}'s default on Everything as Settings draws it, each `{family, section (Settings' section that leads with it), label, caption, info, choices: [{effect, label}] (one `effect: null`, its default: no line), effect ({{owner}}'s pick now; null: the default), line (its id)}`; " +
      "a pick writes `apply_owner_instruction` on `all` replacing `line` with `until` never, the null one ends `line` (`until` now). On {{owner}}'s word, one changes through `apply_owner_instruction` and is deleted through `delete_from_memory` on its id.",
  ],
  surfaces: ["connector", "reads"],
  versioned: true,
});

/** His instruction kept and applied (`applyInstruction`): his token's (his tap: `via` `tap`), or the main session's on his words. */
export const APPLY_OWNER_INSTRUCTION = sharedWrite({
  // Undone by a line that replaces or ends it, a matter it closed by his Undo: not destructive.
  access: "reversible",
  agentTool: { omit: ["via", "skillChange"] },
  allowedAgentRoles: ["main", "worker"],
  input: InstructionRequest.safeExtend({ skillChange: SkillChange.optional() }),
  isHisOnly: true,
  name: "apply_owner_instruction",
  run: async ({ said, skillChange, ...r }, caller) => {
    if (skillChange) {
      writeAuthorizationOf(caller);
      if (
        r.via !== "tap" ||
        r.scope !== skillChange.id ||
        Object.keys(r).some((k) => !["via", "scope", "text"].includes(k))
      ) {
        throw notDone("Manage this skill from Preferences.");
      }
      return await changeLearnedSkill(skillChange);
    }
    if (r.via === "tap") {
      writeAuthorizationOf(caller);
    }
    const touchedIds = [
      ...(r.replaces !== undefined && r.replaces !== "" ? [r.replaces] : []),
      ...(r.alsoReplaces ?? []),
      ...(r.restore !== undefined && r.restore !== "" ? [r.restore] : []),
    ];
    if (caller.can.word === "agent") {
      refuseSendControl(touchedIds, { effect: r.effect, scope: r.scope });
    }
    const isStandingSendWrite =
      r.until !== "now" &&
      r.effect !== "none" &&
      (r.effect === "send-on-schedule" ||
        (r.effect === undefined &&
          touchedIds.length > 0 &&
          readInstructions().some(
            (i) =>
              touchedIds.includes(i.id) && i.effect?.kind === "send-on-schedule"
          )));
    let saidWords: string;
    if (isStandingSendWrite) {
      if (caller.hisWordsOfThisTurn !== undefined) {
        saidWords = caller.hisWordsOfThisTurn(said);
        if (caller.isAssistantWords?.(saidWords) === true) {
          throw notDone(
            "only the owner's own typed or spoken words, or his own Life app, may set `send-on-schedule`."
          );
        }
      } else if (isOwnersApp(caller)) {
        saidWords = caller.hisWords(said);
      } else {
        throw notDone(
          "only the main session on the owner's words of this turn, or his own Life app, may set `send-on-schedule`."
        );
      }
    } else {
      saidWords = caller.hisWords(said);
    }
    let resolvedInto: SendOnScheduleTarget | undefined;
    if (r.effect === "send-on-schedule" && r.until !== "now" && r.into) {
      resolvedInto = await resolveStandingChatTarget(r.into);
    }
    const done = await applyInstruction(
      { ...r, said: saidWords },
      matterOpsOf(hostObserverReaders()),
      resolvedInto ? { resolvedInto } : undefined
    );
    const { closed, line } = done;
    const change =
      line.until !== undefined && Date.parse(line.until) <= Date.parse(line.at)
        ? "Instruction ended"
        : line.replaces === undefined
          ? "New instruction"
          : "Instruction changed";
    caller.acted({
      kind: "done",
      ref: line.id,
      savedWords: line.text,
      what:
        done.matchingPaused === true
          ? "Instruction saved. Life will check open matters when the model is available."
          : closed.length > 0
            ? `${change}, closed ${closed.length} matter${closed.length === 1 ? "" : "s"}`
            : change,
    });
    return done;
  },
  says: [
    "On {{owner}}'s word, record how Life and its agents behave or alert from now on until {{owner}} ends it. Amend the one changed (`replaces`; merge with `alsoReplaces`), not a near-duplicate; end one with `until` now. Old messages aren't re-read: `search` if needed.",
    [
      "How {{owner}} wants Life to behave from now on, held until {{owner}} ends or replaces it. `text`: the complete current wording. Amend the relevant preference by ID, preserving unaffected details and exceptions. Consolidate overlapping prose with the same expiry in one write using `replaces` and an `alsoReplaces` list of additional IDs. Keep independent preferences separate even in the same scope. Omitting `effect` on an edit keeps the control, subject and filter. Only to remove the control, set `effect` to `none` without `about`. Use `read_instructions` if unsure or stale.",
      '`scope`: where it holds, in {{owner}}\'s words ("everything", "people whose number ends in 3", "spam mail", a person or a project by name); every model deciding for {{owner}} reads it with the line and judges where it reaches. A rule on what Life follows takes its topic as scope ("parcels I order"), never "everything".',
      "`effect`, only when it maps cleanly to one that code must enforce without a model, held to `about` (`all`, `person:<id>`, `project:<id>`, `matter:<id>` or `channel:<source or chat key>`; defaults to `scope` when that is one): `quiet` (holds Life's own notifications, no other app's) or `interrupt` (pushes), `batch` (held to set moments: `times`, each HH:MM where {{owner}} is, the ones {{owner}}'s words name; none: one bundle at 9:00), `later` (what Later means: `times`, when {{owner}}'s Later ends, and `home: true` when it waits until {{owner}} is home), `budget`, `sensitive` (a subject never brought up), `alert` (with `alert`, an exact local alert),",
      '`offer` or `private` (whether a matter reaches the open requests and automatic assignment or stays quiet), `high-impact` or `low-impact` (its importance; low keeps it quiet), `direct` ({{owner}}\'s "answer their messages directly", or "get on it whenever they ask for something", in any wording or language: each new message of theirs is {{owner}}\'s request, its work starts at once, even while Only what I ask for is on; notifications still follow Life\'s judgment unless {{owner}} also sets `interrupt`; sends still only as a card {{owner}} answers) or `no-direct`, `drafts` or `no-drafts` (whether a card may carry a draft),',
      '`send-on-ask` ("Send when I ask": the main session may send what {{owner}} asks it to send there without {{owner}}\'s Send), `send-on-schedule` ("Send on schedule without asking": `about` one `matter:<id>`, `into: {channel, chat}` naming one chat by key, required `until` at most 365 days ahead; set only by the main session on {{owner}}\'s typed or spoken words of this very turn or {{owner}}\'s own app, never a worker; lets that matter\'s worker send one plain new text message into that chat per clean scheduled deadline wake while telling {{owner}} each time, still held by any `ask-before-send` in force; offer and set it when {{owner}} asks for recurring messages sent automatically without asking) or `ask-before-send` ("Always ask before sending": every message there waits for {{owner}}\'s Send; on a person, it reaches their 1:1 chat, not groups containing them; with neither, the main session uses its judgment). Everything else (how far Life goes, what to track or drop, what to draft, how to talk) stays words, no `effect`.',
      "`until`, when it ends (ISO, omitted to keep the current expiry, `never` to remove it, `now` to end it on Life's clock); `replaces`, the id of one it corrects. For history, `restore` the old ID with its saved wording, scope and effect, replacing its `restoreTarget`. Words telling Life to drop a topic close at once the open matters they cover. Messages already read are not read again under the new line: when what {{owner}} wants would also be found in earlier ones (a person, topic or kind of message to follow), `search` them now and `create_matter` what still needs following; a line on how Life writes, shows or works needs no look back. {{owner}}'s paired phone or Mac app only: `via` `tap`, made on {{owner}}'s screen. Returns the line kept and the matters it closed: tell {{owner}} both; {{owner}}'s Undo reopens a matter (never closed by this line again) or replaces the line.",
    ].join(" "),
  ],
});

export const INSTRUCTION_TOOLS = [READ_INSTRUCTIONS];

// What he tells Life in a chat, only while the `told-life` source is on: off, nothing would read it.
export const SAVE_OWNER_WORDS_TO_MEMORY = sharedWrite({
  access: "reversible",
  allowedAgentRoles: ["main", "worker"],
  input: SaveOwnerWordsToMemoryInput,
  isHisOnly: true,
  isOffered: () => enabledSources().some((s) => s.toldLife),
  name: "save_owner_words_to_memory",
  run: ({ asked, said }, caller) => {
    const saved = recordToldLife(caller.hisWords(said, "quote"), asked);
    caller.acted({
      kind: "done",
      ref: savedLineRefOf(saved.at),
      savedWords: saved.said,
      what: "Saved to memory",
    });
    return Promise.resolve("Kept: Life reads it at the night's run.");
  },
  says: "Keep what the owner tells Life, only when {{owner}} asked it to remember (\"remember that…\", an interview {{owner}} asked for): `said`, {{owner}}'s own words, verbatim, never a summary, and `asked`, the question {{owner}} answered, if any. Life reads it with the rest of {{owner}}'s day, at the night's run.",
});
