import { z } from "zod";
import { changeFeed, MAX_PAGE } from "../../../memory/changes";
import { readResourceSamples, runs } from "../../../memory/run-log";
import { isoDateTime } from "../../../records/fields";
import { readActionLog } from "../../action-log";
import { designCatalogAt } from "../../design-catalog-store";
import { unchangedOf } from "../../inbox";
import { integrationsNow } from "../../integrations";
import { lifeStatus } from "../../status/life";
import { connectorTool, IfNot } from "../mcp-tool";

// The connector's reads of Life itself: its status, its runs and memory changes, what it did on his word
// (`read_action_log`, `host/action-log.ts`, each act with the words of his that allowed it), and the design catalog;
// and, his token only, his Mac's setup (`read_integrations`, `host/integrations.ts`, the same read Life.app's menu and
// setup and `bun life bridge` use) and what loads it (`read_resource_samples`). Nothing stored.

const page = {
  cursor: z
    .string()
    .optional()
    .describe(
      "The `cursor` of the previous page; follow it until it is null or `remaining` is 0"
    ),
  limit: z.int().min(1).max(MAX_PAGE).optional().describe("Default 50"),
};

export const LIFE_STATUS_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({}),
    name: "read_life_status",
    run: () => lifeStatus(),
    says: "When something seems missing or stale: is Life working, how fresh is its memory, what runs next (JSON). Capture, extraction, consolidation and the index are separate clocks; a missing record is `unknown`.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ steps: z.array(z.string()).optional(), ...page }),
    name: "read_processing_runs",
    run: (q) => runs(q),
    says: "For debugging Life, not for questions about his life. Processing history, newest first (JSON): processing runs (nightly, backfill) with their steps, outcomes, counts and errors; `read_memory_changes` with `run` lists what a run wrote. `steps` picks others.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      about: z
        .string()
        .optional()
        .describe(
          "person:<id>, area:<id>, project:<id> or task:<id> (one ask and, before 2 Nov 2026, its agent's updates and replies)"
        ),
      run: z.string().optional().describe("A run id"),
      since: z.string().optional().describe("Recorded at or after (ISO)"),
      types: z
        .array(z.string())
        .optional()
        .describe(
          "Types or prefixes: observation, correction, inferred_person, ledger, ledger.failed, ledger.reply, fact_check_answer, page"
        ),
      ...page,
    }),
    name: "read_memory_changes",
    run: (f) => changeFeed(f),
    says: "For debugging Life or following what it learned, not for questions about his life. Every change to the memory, past a cursor (JSON): observations extracted and superseded, the owner's corrections (and whether index and pages reflect them yet), inferred people, logged actions, his fact-check answers, committed page changes with their lines. Filters narrow; every item stays reachable.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      before: isoDateTime.optional().describe("Only acts before this instant"),
      limit: z.int().min(1).max(200).optional().describe("Default 50"),
    }),
    name: "read_action_log",
    run: async (q) => readActionLog(q),
    says: [
      'What Life did on his word, newest first (JSON `acts`: when, the act, what it did, `allowedBy` his words verbatim or his answer to the card, and its record\'s ref). `more`: older acts remain; read on with `before`, the last act\'s `at`. Answers "what did you do, and on which of my words?". Each act\'s kind: `fetch("ask/read_action_log")`.',
      [
        "What Life did on his word, newest first (JSON): `acts`, each `{at, act, what, allowedBy, ref}`: `act` its kind (`sent`, a card's draft sent; `calendar event`, `apify run`, written or started on his answer to a card; `todo add`, `todo done`… a change to his to-do list; `ask`, his words handed to the desk; `auto_add`; `agent stop`, `agent start`… a change to his agents, `what` ending with what the desk did: `done`, `refused: <why>` or `not applied yet`; `instruction`, a rule",
        'he gave Life; `setting` and `directory`, a change to his settings or directory; `correction <kind>` and `deleted`, his corrections and deletions; `appointment added` and `appointment withdrawn`, Life\'s reading written to or taken from his calendar; `appointment removed` and `appointment restored`, his Remove and Undo), `what` it did, `allowedBy` his words that allowed it, verbatim, or his answer to the card (`his answer "Send" to "<question>"`, with his note), `ref` its',
        "record (`fetch` opens a card's `dec_…`). `more`: older acts remain; read on with `before`, the last act's `at`. Answers \"what did you do, and on which of my words?\".",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({}),
    isHisOnly: true,
    name: "read_integrations",
    run: () => integrationsNow(),
    says: [
      "His token only. What he can turn on and where each stands, for his app's setup and onboarding (JSON array): each one's group, name, what leaves the computer, its requirements in order, `state` and `why`, and the AI's `howFarBack` choices (picked with `change_setting`'s `backfillFrom`). Fields: `fetch(\"ask/read_integrations\")`.",
      [
        "His token only. What he can turn on and where each stands, for his app's setup and onboarding (JSON array): `id` (`ai`, `voice`, `pendant`, `source:<name>`, `network:<name>`), `group` (`ai`, `voice`, `sources`, `messaging`, `phone`), `name`, `icon` (an asset name both apps ship), `value` (`ask` and `answer`: one example), `privacy` (what leaves the computer, to whom, how to turn it off), `requirements` in the order he meets them, each with `done` (`permission` `check`;",
        "`sign_in` `with`; `key` `name`, `opens` the page where it is made; `credits` `with`; `install` `what`; `device` `what`), `state` (`off`, `waiting_on_user`, `connecting`, `working`, `broken`) and `why` (plain words, for waiting_on_user and broken); a source's `holds` (what it holds, as one line) and `backfill` (how far its backfill reads, or that its import is paused); the AI's `howFarBack` (`choices`, each a `from` day, a `label`, its `tokens`, `hours` and `usd` when billed,",
        "and the `picked` day, written with `change_setting`'s `backfillFrom`).",
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
  connectorTool({
    access: "read",
    input: z.object({}),
    isHisOnly: true,
    name: "read_resource_samples",
    run: async () => readResourceSamples(),
    says: [
      "His token only. What loads his Mac, for his app, not questions about his life (JSON): the last hour's samples, one a minute, and `latest`: CPU and memory per group of Life's processes, load, free memory, swap, disk, battery, power, thermal; null where its tool failed. Fields: `fetch(\"ask/read_resource_samples\")`.",
      "His token only. What loads his Mac, for his app, not for questions about his life (JSON): `hour`, the last hour's samples at one a minute, oldest first, and `latest`. A sample: `time`; `procs`, per group of Life's processes (`life.<command>`, `voice.<helper>`, `embedder`, `describer`, `homeserver`, `bridge.<network>`, `agent.<id>`) `[cpu %, rss MB]`; `load` (1, 5, 15 min), `memFree` (%), `swapMb`, `diskFreeGb`, `battery` (%), `power` (`ac`, `battery`), `thermal` (`nominal` or a warning level); any of them null when its tool failed.",
    ],
    surfaces: ["connector"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ ifNot: IfNot }),
    name: "read_design_catalog",
    run: ({ ifNot }) => {
      const catalog = designCatalogAt().read();
      return Promise.resolve(
        // A spread, because the tool answers one object of JSON's own type.
        catalog.version === ifNot ? unchangedOf(ifNot) : { ...catalog }
      );
    },
    says: "The design catalog (JSON): its `basics` (thread text, spacing and the owner bubble), the live `components` the phone draws and the `draft` ones (`blocks` is the building blocks they need).",
    surfaces: ["connector", "reads"],
  }),
];
