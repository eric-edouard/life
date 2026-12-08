import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type AssignmentRow,
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  openAssignmentsOf,
  openTurn,
} from "../../desk-store/desk-read";
import { lifeServerOf, tool } from "../../host/http/mcp-tool";
import { CHANGE_REGISTERED_AGENT } from "../../host/http/tools/agent-tools";
import { CHANGE_APPOINTMENT } from "../../host/http/tools/appointment-tools";
import { REQUEST_DECISION } from "../../host/http/tools/decision-tools";
import {
  CHANGE_DIRECTORY_ENTRY,
  CHANGE_SETTING,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
} from "../../host/http/tools/his-word-tools";
import { inputAt, type SharedWrite } from "../../host/http/tools/shared-write";
import { CHANGE_TODO_ITEM } from "../../host/http/tools/todo-list-tools";
import { DECISION_RULES } from "../../memory/decisions/decision-request";
import { PHONE_SETTINGS_LINE } from "../../records/main-session-wire";
import type { Desk } from "../store/desk-writes";
import { pendingDecisionsOf } from "./agent-actions";
import { doorCallerOf } from "./door-caller";
import { type DoorTool, doorRoleOf } from "./door-tool";
import { mainSessionToolsOf } from "./main-session-tools";
import { outsideWorkToolsOf } from "./outside-work-tools";
import { refuseAtDoor } from "./turn-refusal";
import { workToolsOf } from "./work-tools";

// The door's MCP tool surface (`desk-door.ts` serves it on `/mcp/<agt_…>`): an agent's own work (`work-tools.ts`), the
// main session's (`main-session-tools.ts`), outside work (`outside-work-tools.ts`), and the nine writes the connector
// shares with their door text (`sharedAtDoor`, `host/http/tools/shared-write.ts`). Each agent's door lists only the
// tools of its role (`doorRoles`, `doorRoleOf`); each tool's run gets its caller (`doorCallerOf`).

const NO_TURN =
  "No desk turn of yours is running: he wrote in your session himself (the Life plugin serves your door there, its tools named `mcp__life__<tool>`). Your tools act on the assignment you name with `assignment`, or on your one open assignment.";

/** One open assignment as a line: its id, its matter, its wait and its open card. */
const assignmentLineOf = (desk: Desk, s: AssignmentRow) =>
  `- \`${s.id}\`: ${s.matter_id ? `matter ${s.matter_id}` : "your project"}; waits until ${s.wait_until ?? "nothing"} (${s.wait_reason ?? "no reason"}); open cards: ${
    pendingDecisionsOf(desk.db, s)
      .map((d) => d.id)
      .join(", ") || "none"
  }`;

/**
 * The assignment a call acts on: its desk turn's (a name that is not it refused); outside one (he wrote in the agent's
 * session himself), the open one it names (`assignment`), else its one open assignment, else, with none open, its
 * newest; several open and none named is refused with their list.
 */
function assignmentOfCall(desk: Desk, id: string, named?: string) {
  const turn = openTurn(desk.db, id);
  if (turn) {
    const s = assignmentOf(desk.db, turn.assignment_id);
    if (!s || (named && named !== s.id)) {
      throw new Error(`Not done: this desk turn is on ${turn.assignment_id}.`);
    }
    return { s, turn };
  }
  const open = openAssignmentsOf(desk.db, id);
  let s: AssignmentRow | null | undefined;
  if (named) {
    s = open.find((x) => x.id === named);
  } else if (open.length <= 1) {
    s = open[0] ?? currentAssignmentOf(desk.db, id);
  }
  if (!s) {
    const why = named
      ? `${named} is not one of your open assignments`
      : "You hold several: name one";
    throw new Error(
      `${NO_TURN} ${why}:\n${open.map((x) => assignmentLineOf(desk, x)).join("\n")}`
    );
  }
  return { s, turn: undefined };
}

/**
 * Agent `id`'s door: the tools of its role (`doorRoleOf`), registered as the connector's are (`tool()`), each refused
 * unless the agent is active (`read_packet` aside), and each acting on the assignment its call is on
 * (`assignmentOfCall`): its desk turn's, or, outside one, the one named.
 */
export function doorServer(desk: Desk, id: string) {
  const server = lifeServerOf(
    "door",
    new McpServer({ name: "desk", version: "1" })
  );
  const role = doorRoleOf(agentOf(desk.db, id));
  const door = ({ doorRoles, run, ...def }: DoorTool<z.ZodObject>) =>
    doorRoles.includes(role) &&
    tool(server, {
      ...def,
      input: def.input.extend({
        assignment: z
          .string()
          .optional()
          .describe(
            "Only outside a desk turn (he wrote in your session himself): which of your open assignments this is on; with one open, leave it out."
          ),
      }),
      run: async ({ assignment, ...args }, call) => {
        const a = agentOf(desk.db, id);
        if (def.name !== "read_packet" && a?.status !== "active") {
          throw new Error(`Not done: ${id} is not active.`);
        }
        const at = assignmentOfCall(desk, id, assignment as string | undefined);
        refuseAtDoor(desk, def.name, args, at.turn, a, at.s);
        const r = await run(
          args,
          at.s,
          at.turn,
          doorCallerOf(desk, a, at.s, at.turn, call)
        );
        if (typeof r === "object" && r !== null && "error" in r) {
          throw new Error(String(r.error));
        }
        const done =
          (r as string | Record<string, unknown> | undefined) ?? "Done.";
        return def.name === "read_packet" && !at.turn
          ? `${NO_TURN}\n\n${done}`
          : done;
      },
    });
  /** A write the connector shares (`SharedWrite`): its door text and input, a `write` as every tool here but a read. */
  const sharedAtDoor = (w: SharedWrite<z.ZodObject>, says: string) =>
    door({
      access: "write",
      doorRoles: w.doorRoles,
      input: inputAt(w.input, w.door),
      isOffered: w.isOffered,
      name: w.name,
      run: (args, _s, _turn, caller) => w.run(args, caller),
      says,
    });
  for (const t of [
    ...workToolsOf(desk, id),
    ...mainSessionToolsOf(desk),
    ...outsideWorkToolsOf(desk, id),
  ]) {
    door(t);
  }
  sharedAtDoor(
    REQUEST_DECISION,
    [
      `Ask the owner one decision (one open at a time per matter). ${DECISION_RULES} A card first comes back as its preview, as his phone shows it, and nothing is asked: read it as he will, run the self-check, then repeat it unchanged with \`previewed\` to ask it, or change it (the main session skips \`previewed\` and gets \`shown\` in the response). The subject may be any matter you hold, or one of its steps (none given: this turn's matter's id, so for \`ends: "step"\` name the`,
      `open step): a card on another assignment's matter is filed under it, and his answer wakes that one; a matter you do not hold is refused. Or \`withdraw\` (the id of a card of this turn's assignment; one filed under another is withdrawn from its turn) with \`why\`. His answer wakes you. A draft into a chat another agent's open card holds waits on it (the result's \`waits\`): its holder yields, merges or keeps; silent 10 minutes, yours is asked, replacing that card, and his Send`,
      `withdraws it. \`draft.contested\` wakes you when another agent's card waits on yours: read it (\`read_decision\`), then yield (\`withdraw\` yours), merge (one card for both: \`merges\` its id; yours is withdrawn and its agent hears his answer too) or keep (\`keep\` its id, with \`why\`: it waits until yours settles, and its agent reads why). \`draft.kept\`: the holder kept its card against yours: read why (\`read_decision\` yours), then withdraw yours or let it wait.`,
    ].join(" ")
  );
  sharedAtDoor(
    CHANGE_REGISTERED_AGENT,
    [
      "The main session only, on his words (`said`, his own words of this ask, verbatim): his word about his registered agents, as the connector's tool takes it. Start one (on a matter's `step`: it goes to the agent that takes it, his words its goal; on a `project`; or `role` `personal`), `stop`, `resume`, `re_point`, `rename`, `change_model`, or `hand_over` (decision 78: `step` with `agent`, the matter to that agent; `step` with `runtime`, the matter to a new agent of its own",
      "there; `agent` with `runtime`, the whole agent there; the new holder is told what the old session did since its notes, and the move's phase is then on `read_matter`). Never on the main session itself. The same change twice in one ask is done once. Returns what the desk did, or why not.",
    ].join(" ")
  );
  sharedAtDoor(
    CORRECT_MEMORY,
    [
      "The main session, on his words (`said`, his own words of this ask, verbatim), or the caretaker, on his complaint's (`said`, the words of a complaint it is fixing, verbatim): one correction to Life's memory, as the connector's `correct_memory` takes it for `memory` (`correction`: a fact wrong, kind `wrong`, or no longer true or done, kind `outdated`, with its obs_ ids; on a whole matter, `matter` its id: kind `outdated` (he says it is done: its open steps close, its to-do",
      'items ticked, his words its note; with `outcome` `dropped`, he drops it: its to-do items removed, not ticked), `matter-reopened` (he reopens a closed matter: its ticked to-do items unticked, its facts open again, his words its note), `matter-holder` (`holder` `owner`: his "I\'m handling it", Life starts nothing on it; `life`: he hands it back), `matter-later` (his Later: `until` an ISO time to come, or none: until something changes; off his list meanwhile), `matter-feedback`',
      "(`feedback` `useful` or `not_useful`: whether it was worth his attention, as he said; null takes his mark back), `matter-direction` (`goal`, `nextStep`), `matter-important`, `matter-project`, `matter-icon`; his Later on a card or question of his inbox, kind `deferred` with its `ref` (`until` an ISO time to come, or none: Life's time), when his words put it off; or, when his words dismiss one of Life's own questions about who someone is (\"I don't care\", \"doesn't matter\",",
      '"skip"), kind `decision-dismissed` with its `ref`: never asked again; when his words answer one of them, as his tap would (the person he means added first with `change_directory_entry` when not in his directory): a guessed person or a Contacts card, kind `same-person` from its `ref` to that person (a guess Life got right: kind `this-is`, `person` its `ref`, `nameOrHandle` its first name); a name, kind `this-is` for each of its names (`nameOrHandle`) with `person` that',
      "person; `tell_life` alone leaves it asked. Never tell him to tap Later). Returns the lines written.",
    ].join(" ")
  );
  sharedAtDoor(
    DELETE_FROM_MEMORY,
    "The main session only, on his words (`said`, his own words of this ask, verbatim): what goes from his memory, as the connector's `delete_from_memory` takes it (`refs`, `cuts`, `about`, `withSources`): a preview first, then the same set with its `confirm`. Nothing is written without the preview's `confirm`."
  );
  // His to-do list, his calendar's appointments, what he tells Life and his directory: the connector's own writers, on
  // his words of this ask (rulings of 22 Nov 2026: "Ask Life should have everything", "Ask Life should be able to edit the
  // directory of course").
  sharedAtDoor(
    CHANGE_TODO_ITEM,
    "The main session only, on his words (`said`, his own words of this ask, verbatim): one change to his to-do list, as the connector's `change_todo_item` takes it (`kind` add, edit, done, undone, remove or restore; `target` an item's id from `read_open_todo_items`, all but add). Returns the line saying what changed."
  );
  sharedAtDoor(
    CHANGE_APPOINTMENT,
    "The main session only, on his words (`said`, his own words of this ask, verbatim): his Remove or Undo of an appointment Life added to his calendar (`appointment`, its `apt_` id from `read_appointments`): `remove` deletes its event and Life never writes it again; `restore` lifts that. `result`: `removed`, `restored`, or `failed` with its `reason`."
  );
  sharedAtDoor(
    TELL_LIFE,
    'The main session only, when he asks Life to remember something ("remember that…"): `said` his own words of this ask, verbatim, never your summary; `asked` the question he answered, if any. Life reads it with the rest of his day, at the night\'s run.'
  );
  sharedAtDoor(
    CHANGE_SETTING,
    [
      `The main session only, on his words (\`said\`, his own words of this ask, verbatim): the monthly amount Life may spend, in billed dollars (\`monthlyUsd\`; his subscriptions don't count; past it, background work slows; one piece of work stops and asks at 2% of it), or the edge's look (\`aura\`, every value whole, as his halo settings save it), or the apps he pays with (\`payWith\`, the whole list, his current ones kept unless he changed them: each \`{currency, app: {name,`,
      `url}, payer?}\`, \`url\` an https link into the app, \`payer\` a \`project:\` or \`person:\` ref of his directory when he pays as it, absent for himself), or his preferences (\`preferences\`, only the keys he changed, \`null\` puts one back to its default: \`askWithinDays\` (3: a step he owes asks him this many days before it is due), \`urgentWithinHours\` (3: a card's push breaks through this near its deadline; 0 never by deadline), \`ownPromiseWaitHours\` (3: an agent waits`,
      `this long on his own promise; 0 at once), \`calendarReminderMinutes\` (30: the reminder on Life's appointments; 0 none), \`autoAddDaily\` (3: to-do items auto-added a day; 0 pauses), \`minInterruptImpact\` (\`medium\`: below it a matter stays quiet; \`low\`, \`medium\` or \`high\`), \`wakeSettleSeconds\` (60: new messages must be quiet this long before they wake an agent; 0 at once; for one person, matter or chat, his \`direct\` through \`record_instruction\`); say the new`,
      `value and its default), or one setting of his phone (\`phone\`, \`{key, value}\`: ${PHONE_SETTINGS_LINE}), which his phone applies when your answer reaches it (Face ID before Send turns off only once he confirms with his Face ID there); never on words spoken to Life. His mode (\`prepare\`, \`tell\`, \`out\`) or how loud every push is (\`quiet\`, \`interrupt\`) is \`record_instruction\` with \`scope: "all"\`, never this. The send guard, a send only as the exact draft he tapped`,
      `and what leaves the Mac are never settings. Returns the Mac's settings as they now stand (\`preferences\` with defaults filled in), when it changed one, and with \`phone\`, what his phone does.`,
    ].join(" ")
  );
  sharedAtDoor(
    CHANGE_DIRECTORY_ENTRY,
    "The main session only, on his words (`said`, his own words of this ask, verbatim): one change to his directory (his people, organizations, projects, areas, goals and what Life may keep), as the connector's `change_directory_entry` takes it (`kind`, `action` add or edit, `id`, and the entry's fields). Projects are pure context (they start no agent). Checked on a copy first: refused, changing nothing, when his directory would not stay consistent. Returns what changed."
  );
  return server;
}
