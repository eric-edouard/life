import { z } from "zod";

import { Refused } from "../../../core/refused";
import {
  filterVisibleMatterStepsOf,
  resolveVisibleMatterSourcesOf,
  visibleMatterBookOf,
} from "../../../memory/matters/matter-direct";
import { readMatterById } from "../../../memory/matters/matter-index-reads";
import { readThreadBook } from "../../../memory/matters/matters";
import type { MatterRow } from "../../../memory/needs-owner/matter-list";
import {
  CLOSED_PAGE,
  MATTER_STATES,
  oneMatter,
} from "../../../memory/needs-owner/matter-list";
import {
  byAsked,
  requestsOnMatterOf,
} from "../../../memory/needs-owner/owner-request-model";
import type { RequestForOwner } from "../../../memory/owner-requests/requests-for-owner";
import {
  readPeople,
  withNetworkIdentities,
} from "../../../memory/people/read-people";
import { dayNow } from "../../../memory/time/zone-store";
import { annotationsForEntities } from "../../../plugins/plugin-annotations";
import { MatterListQuery } from "../../../wire/matter-list-query";
import {
  readActiveAgentOf,
  readAgentsOnMatter,
} from "../../agents/registered-agents";
import { matterBriefingPartsOf } from "../../matters/matter-briefing-inputs";
import {
  readMatterList,
  matterRowsNowOf,
  readMatterRowsNow,
} from "../../matters/matter-rows";
import { readMatterTalk } from "../../matters/matter-talk-read";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../messaging/hidden-in-life";
import { cardForApp } from "../../open-requests/card-for-app";
import {
  answerVersionOf,
  matterRequestsForOwnerOf,
  readOpenRequestsAndKey,
  readScheduledMatterRequests,
  unchangedOf,
} from "../../open-requests/open-requests";
import { withOwnChatWords } from "../../open-requests/owner-request-chat-files";
import { readMatterSpending } from "../../status/spending-read";
import { connectorTool, IfNot } from "../mcp-tool";

/** A matter row as an agent reads it: its people by ref and name, without what only a screen draws; no `newestOpenStep`, its `nextStep` says what is open; no `lastWords`, which only the main session's digest tells. Pure. */
const rowForAgentOf = <
  R extends Pick<MatterRow, "icon" | "lastWords" | "newestOpenStep" | "people">,
>(
  row: R
) => ({
  ...row,
  icon: undefined,
  lastWords: undefined,
  newestOpenStep: undefined,
  people:
    row.people &&
    Object.fromEntries(
      Object.entries(row.people).map(([role, parties]) => [
        role,
        parties.map(({ name, ref }) => ({ name, ref })),
      ])
    ),
});

const optionalFilter = z.string().optional();

// The connector's matters: the running ones (`read_matters`) and one whole (`read_matter`).

/** What `document` spends on its open steps' words in an agent's read: half its budget, their whole words being in `steps`. */
const AGENT_OPEN_STEP_CHARS = 15_000;

/** Default number of newest steps returned by `read_matter` for an agent when `limit` is omitted. */
const AGENT_MATTER_STEPS = 5;

export const MATTER_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      view: z
        .literal("compact")
        .optional()
        .describe(
          "For open or running lists: short visible rows and total. Omit for details."
        ),
      area: optionalFilter.describe("Area id or name"),
      before: optionalFilter.describe(
        "Closed only: the last page's nextBefore, or an instant"
      ),
      ifNot: IfNot,
      includeHidden: z.boolean().optional(),
      noProject: z
        .boolean()
        .optional()
        .describe(
          "Only the matters that sit in no project (an area chip's list)"
        ),
      person: optionalFilter.describe("Name, alias or id"),
      project: optionalFilter.describe("Project id or name"),
      state: z
        .enum(MATTER_STATES)
        .optional()
        .describe("running (the default), open or closed"),
    }),
    mainSessionHelp:
      'For a complete linked list with counts, use a life:items fence with {"matters":{"state":"open"}} or state "running". For filters, use view "compact" to check names and get the matching fence.',
    name: "read_matters",
    run: async (
      { ifNot, includeHidden, view, ...q },
      { can, reader, server }
    ) => {
      if (view === "compact") {
        const query = MatterListQuery.safeParse({
          ...q,
          state: q.state ?? "running",
        });
        if (!query.success || includeHidden === true)
          throw new Refused(
            "invalid_arguments",
            "Compact lists cover visible open or running matters only."
          );
        const rows = await readMatterList(query.data);
        const matters = rows.map(({ next: _next, ...row }) => row);
        const version = answerVersionOf(JSON.stringify([query.data, matters]));
        if (version === ifNot) return unchangedOf(version);
        return {
          matters,
          total: matters.length,
          version,
          ...(server.isMainSession && {
            show: [
              "To display the entire live list, return this fence on its own lines. Life supplies the count and links.",
              "```life:items",
              JSON.stringify({ matters: query.data }),
              "```",
            ].join("\n"),
          }),
        };
      }
      const answer = await readMatterRowsNow(q, readActiveAgentOf());
      if (can.isHisRead && includeHidden !== true) {
        const visibility = await readHiddenSubjectsNow();
        if (hasAnyHidden(visibility.hidden)) {
          const filtered = {
            ...answer,
            matters: answer.matters.filter(
              (m) => !visibility.isMatterHidden(m)
            ),
          };
          const version = answerVersionOf(
            JSON.stringify([
              filtered.matters,
              filtered.nextBefore,
              visibility.stamp,
            ])
          );
          if (version === ifNot) {
            return unchangedOf(ifNot);
          }
          return { ...filtered, version };
        }
      }
      if (answer.version === ifNot) {
        return unchangedOf(ifNot);
      }
      return reader.kind === "agent"
        ? { ...answer, matters: answer.matters.map(rowForAgentOf) }
        : answer;
    },
    says: [
      "Short visible rows: `view: compact`. For what runs in {{owner}}'s life (an errand for someone, a purchase, a repair, a trip being arranged): the running matters, most pressing first (JSON): status, whether it needs {{owner}}, goal, next step, people, icon, dates, agent. `state` `open` adds dormant and asleep; `closed` lists ended, paged by `before`. Of one person, project (with its `situation`) or area. `read_matter` opens one. Steps on no Matter: `read_day`, section `open`.",
      [
        `For what is open in {{owner}}'s life as running things (an errand for someone, a purchase, a repair, a trip being arranged): the running matters (open, not dormant, not asleep until a date), most pressing first (JSON, \`matters\`). \`state\` \`open\` adds the quiet ones (status dormant) and the asleep ones, after the running ones, parked last; \`state\` \`closed\` lists the ended ones instead, newest ended first, ${CLOSED_PAGE} a page (\`nextBefore\`: pass it as \`before\` for the next). Each: \`id\`, \`name\`, matter`,
        "`status` (waiting_on_someone, moving, stuck; dormant; done, closing), `pendingOwnerRequestCount` (how many open requests about it wait on {{owner}} now; `read_matter` lists every one), `needsYou` (whether it needs {{owner}}: its next step is {{owner}}'s answer or something only {{owner}} does, unless it is stuck, or `pendingOwnerRequestCount` is above 0), `goal` and `nextStep` (`kind` `do`, or a wait: `wait_event`, `wait_owner`, `wait_owner_request`; `waitsOn`; `by` is always `life`),",
        "`people` by role (`owedTo`, `waitingOn`, `with`: parties, each `ref`, `name`, `kind` person or organization, `line` (what they are to {{owner}}) and `picture` (`id`, for `read_people_and_organization_pictures`), from its open steps), `areas` and `projects` (names), `icon` (`key`, one of Life's icon set; `by` is always `life`; absent: none, show the area's), `newestOpenStep`, `lastStep` (the last thing that happened, never an open, dropped or replaced step: `day`, `text`), `openedAt` (its first step's instant),",
        "`dueOn` (the earliest date of its open steps, a day), `lastStepAt` (its newest step of any kind, open ones too), a closed one's `endedAt` and `outcome` (done; dropped: it won't be done ({{owner}}'s Drop, or the item removed from {{owner}}'s list); closing: Life reads it over until {{owner}}'s word), `agent`, the registered agent working on it or on its project, `control` (life or owner), and `heldSince` (when {{owner}} holds it; absent while Life does). Optionally of one person, project or area (`noProject`: only those that sit in no project,",
        `with an area); of one project, \`project\` also carries \`situation\`: where it stands now, Markdown parts written to {{owner}} as "you" (\`markdown\`), each citing the matter steps it rests on (\`cites\`; Life's reading of its matters, empty until it is made). A registered agent gets people as \`ref\` and \`name\`, and no \`icon\` or \`newestOpenStep\`.`,
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    defaultAgentLimit: AGENT_MATTER_STEPS,
    input: z.object({
      id: z
        .string()
        .min(1)
        .describe(
          "A matter id, or the id of one of its steps (an observation or a to-do item)."
        ),
    }),
    isLoadedAtStart: ["main", "reader", "worker"],
    name: "read_matter",
    paged: "steps",
    run: async ({ id }, call) => {
      const { can, isBudgeted, reader } = call;
      // An agent's answer may be cut at the end of a list, so its lists come newest first.
      const ordered = <T>(list: readonly T[]) =>
        isBudgeted === true ? list.toReversed() : [...list];
      const people = await readPeople();
      const found = await readThreadBook(id, people, dayNow());
      const matter =
        found &&
        (await oneMatter([id], {
          agentsOf: readAgentsOnMatter,
          book: found.book,
          people,
          spendingOf: readMatterSpending,
        }));
      if (!matter) {
        throw new Refused("not_done", `No matter ${id}.`);
      }
      const { requestsForOwner: open } = await readOpenRequestsAndKey({
        forMatters: true,
      });
      const [row] = matterRowsNowOf([matter], open);
      const talk = readMatterTalk(
        matter.id,
        isBudgeted === true ? AGENT_OPEN_STEP_CHARS : undefined
      );
      const [sources, steps, told, visibility] = await Promise.all([
        resolveVisibleMatterSourcesOf(readMatterById(matter.id)),
        filterVisibleMatterStepsOf(matter.steps),
        filterVisibleMatterStepsOf(
          (talk.history ?? []).flatMap((line) =>
            line.kind === "step" && line.ref !== undefined
              ? [{ at: line.at, line, ref: line.ref }]
              : []
          )
        ),
        can.isHisRead ? readHiddenSubjectsNow() : Promise.resolve(undefined),
      ]);
      const toldLines = new Set(told.map((s) => s.line));
      // An agent reads the body in `document` alone and each step in `steps` alone.
      const forReader =
        reader.kind === "agent" && row
          ? {
              ...rowForAgentOf(row),
              ...talk,
              body: undefined,
              history: talk.history?.filter((h) => h.kind !== "step"),
              situation: undefined,
            }
          : {
              ...row,
              ...talk,
              history: talk.history?.filter(
                (h) => h.kind !== "step" || toldLines.has(h)
              ),
              ...(can.isHisRead
                ? matterBriefingPartsOf(
                    visibleMatterBookOf(found.book).find(
                      (m) => m.id === matter.id
                    ),
                    open,
                    people,
                    visibility
                  )
                : {}),
            };
      const annotations =
        annotationsForEntities("matter", [matter.id]).get(matter.id) ?? [];
      const agentStepLimit = call.page?.limit;
      const agentStepOffset = Number(call.page?.cursor ?? 0);
      const hasMoreAgentSteps =
        reader.kind === "agent" &&
        agentStepLimit !== undefined &&
        agentStepOffset + agentStepLimit < steps.length;
      return {
        ...forReader,
        ...(forReader.history !== undefined && {
          history: ordered(forReader.history),
        }),
        told: ordered(forReader.told),
        ...(annotations.length > 0 ? { annotations } : {}),
        ...(sources.length > 0 ? { sources } : { sources: undefined }),
        steps: ordered(steps),
        ...(hasMoreAgentSteps
          ? {
              moreSteps: `Pass cursor/limit for older steps, or fetch("${matter.id}/thread") for the full timeline.`,
              stepsTotal: steps.length,
            }
          : {}),
        requestsForOwner: [
          ...matterRequestsForOwnerOf(
            // The matter view has no network identities: only this matter's few requests read theirs.
            await withNetworkIdentities<RequestForOwner>(
              requestsOnMatterOf(open, matter.id),
              people
            ),
            matter.id,
            can.isHisRead
          ).map(cardForApp(call)),
          ...(await readScheduledMatterRequests(matter.id, people)),
        ]
          .map(withOwnChatWords(call))
          .toSorted(byAsked),
        spending: matter.spending,
      };
    },
    says: [
      `One matter, by its id or a step's (JSON): its \`read_matters\` fields, open requests for the owner, Life's \`situation\`, newest ${AGENT_MATTER_STEPS} steps for an agent (\`limit\`/\`cursor\` for older; all for apps), agents and waits, communication styles, spending, and {{owner}}'s words told to its worker. Full timeline: \`fetch("<id>/thread")\`.`,
      [
        "One matter, by the id `read_matters` or `read_day` gives (JSON): its fields as `read_matters` gives them (`pendingOwnerRequestCount` included; `nextStep` also has `context`, Markdown with `life:<ref>` links, when {{owner}}'s word or Life's draft gave one), then `requestsForOwner` (every open request about it, each as `read_pending_owner_requests` gives it: in the order they were asked, the newest last, Life's own guesses after), `situation` (Life's reading of what it is and",
        'where it stands, Markdown parts written to {{owner}} as "you", each with the refs it `cites`; empty until the night makes it, for a matter of two steps or more), `steps`, every step in time order, newest first for a registered agent; `next`, when given, opens the older steps as `cursor` (the episodes, observations and to-do items that belong to it: `ref`, `day`, `kind`, `text`, `quote`, `when`, `with` (a party), and `ending` once it ended: `by` record (retired, `why`), ticked, or link (probably done, `quote`: the later words, until {{owner}}\'s word); its thread, the messages,',
        "calls and lines its facts cite: `fetch` `<id>/thread`), and `agents`: the registered agents working on it now and before (status, what each waits for and until when, last turn, link). Each agent has `wakesOn`: what will wake it, exhaustively (each message or call it listens for, by person, chat, app or words; a payment; {{owner}}'s answer to its open card; anything near its matter), and `statusSince`; then `communicationStyles`: how {{owner}} writes with each of its people {{owner}} knows (lines;",
        "none when none has one): a draft to them follows it. `spending`: turns recorded for this matter when work began, excluding turns with unknown matter, `tokens`, `estimatedListPriceCost` ({{owner}}'s plans' turns at list price, never metered), `meteredUsageCost` (dollars OpenRouter charged for turns on pi; only when any) and `hasCompleteCostData` (false: one turn without a price, cost or usage, a floor); none when the agent service can't be read. `told`: {{owner}}'s words in its conversation, oldest first (newest first for a registered agent), as its worker was handed them (`at`, `words`, `kind`:",
        "`redraft`, a change {{owner}} asked of its draft). When present on the matter: `deadline`, `sources` (cited evidence quotes, channels and refs), and `unknowns`. The matter as its events read: `lifecycle` (open, closing: Life reads it over until {{owner}}'s word, closed), `closed` once closed (`at`, `ending` done or dropped, `proof`: who proved it, code, model or owner, and the records it rests on, `refs`, each `at` and `ref`; `why` junked when its mail was since moved to",
        "junk or trash), `control` (life, or owner: {{owner}} holds it, by {{owner}}'s word, {{owner}}'s own send or {{owner}}'s hand edit), `mode` (what Life may do on it unasked, by {{owner}}'s instructions: handle, prepare, tell or out), `watch` while it waits (`expects`, `who`, `until`: silence past it makes it due), `work` (its worker as the agent service leases it: `agent`; `lease` running: a turn runs now, idle: between turns, or with no `agent` none holds it, parked: stopped; `lastResult`, its last turn's",
        "outcome) and `history` (dated lines, oldest first, newest first for a registered agent: `at`, `kind` opened, step, watch, deferred or closed, with `text`, `ref` and `ending` when they have them). `matterBriefing`: what its page opens with, written for {{owner}}: `headline` (where it stands, one sentence; absent until {{owner}}'s newest answer is in it) and `parts` (what is open beside the requests: `title`, `text`, `date`), with one drawing (`visual`) when seeing helps; absent until written. `document`: its working document. A registered agent gets neither these nor `situation` (its words are in `document`) and a `history` without its steps (they are in `steps`).",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
];
