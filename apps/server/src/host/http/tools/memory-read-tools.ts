import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hasAddOn } from "../../../core/add-ons";
import { readObservation } from "../../../memory/changes";
import { readsOnce } from "../../../memory/find-refs";
import { openById } from "../../../memory/open-by-id";
import { PERSON_PICTURES, pictureFileOf } from "../../../memory/party";
import { placesOf } from "../../../memory/places";
import { area } from "../../../memory/read-area-page";
import { day } from "../../../memory/read-day";
import { offersOf } from "../../../memory/read-person-page";
import { deepLinkOf } from "../../../memory/refs";
import { searchInWorker } from "../../../memory/search-in-worker";
import { chatsOf } from "../../../memory/words";
import { personalParts } from "../../../personal/person-parts";
import { isoDateTime } from "../../../records/fields";
import { readPublishedMeeting } from "../../appointments-calendar";
import { readPeopleAndOrganizations } from "../../matter-rows";
import { connectorTool, Day, type LifeServer, toolPageOf } from "../mcp-tool";

// The connector's reads of his memory: search, open by id, a day, people and organizations, an area, chats, places,
// one observation, and the pictures people show. People's pictures leave the Mac for any app he paired, never for a
// paired agent (SECURITY.md, his word of 20 Nov 2026).

const range = {
  from: Day.optional().describe("Earliest day"),
  to: Day.optional().describe("Last day, included"),
};

/** `fetch`'s arguments: an id, and a recording's page or cut. */
export const FetchArgs = z.object({
  at: isoDateTime
    .optional()
    .describe("A recording cut from this instant (a call's `at`)"),
  fromTurn: z.int().min(0).optional(),
  id: z
    .string()
    .describe(
      "Conversation id, unit id or turn ref from another tool, or a read part ref from Next reads"
    ),
  limit: z.int().min(1).max(500).optional(),
  until: isoDateTime
    .optional()
    .describe("A recording cut before this instant (a call's `until`)"),
});

/** Opens any `fetch` ref with per-request appointment calendar bounds, `server`'s tool pages among the ask pages (`toolPageOf`). */
export const openFetched = (
  { at, fromTurn, id, limit, until }: z.infer<typeof FetchArgs>,
  server: LifeServer
) =>
  openById(
    id,
    fromTurn,
    limit,
    readPeopleAndOrganizations,
    readsOnce(readPublishedMeeting),
    { at, until },
    (page) => toolPageOf(server, page)
  );

/** What `read_people_and_organizations` returns (its page): the parts on offer are only those whose add-on is on (`personalParts()`), so a client is never told of one that is not there. */
export function peopleAndOrganizationsPage() {
  const offers = offersOf(personalParts()).map(
    (o) => `, \`${o.part}\` (${o.about})`
  );
  return [
    "With a `name` (a name, alias or id), JSON, `now`: who they are (`ref`, `name`, `kind`, `line`, `picture`), `level` (how close), `lastExchangeAt`, `needsYou` (a running matter of theirs needs him, or an ask about them on no matter waits); `decisions` (those asks, the same decisions as `read_inbox` gives, answered with `answer_decision`: answered anywhere, gone from both); `reach` (per app, the accounts that open, with links); `details` (birthday,",
    `home, work, family, handles: his directory, then his Contacts); \`communicationStyle\` (how each writes to the other: draft his messages to them in it) (\`communicationStyleState.digest\`: a draft's \`styleDigest\`); \`episodes\` (what their time together was about, by month); \`situation\` (Life's reading of who they are to him and where things stand${hasAddOn("relationships") ? ", how they get along" : ""}: Markdown \`parts\` written to him as "you", each with the refs it \`cites\`); an organization's \`domains\` and \`people\` (their`,
    `role, \`until\` once they left); \`open\` (their running matters as \`read_matters\` gives them, the most pressing first); \`knows\` (the parts Life holds, each with its ref for \`fetch\` and its first sentence): \`page\` (who they are to the owner, as Life's page says)${offers.join("")}, \`evidence\` (the observations linked to them, the episodes and the recorded conversations, newest first; \`before\` a day pages back), \`latest\` (their newest exchanges with him, five a`,
    "page, JSON; `before` a day pages back), `reach` (every account they are reached on, JSON, paged: `fetch` its `next` ref; `now`'s `moreReach` opens it). Within about 6,000 characters: `more` counts what each list left out (`decisions`': `read_inbox`; `open`'s: `read_matters` with `person`; `episodes`': the `evidence` part); `reach` keeps to a third of the room, the accounts it has no room for listed in `details` (`from` reach). A name two",
    "people go by: `candidates` (`more.candidates` counts those left out: the list with `query` gives them all) and the first's `now`; someone only heard: `heard` and their `evidence` (`nextBefore` pages back); a name no one goes by: `noOne` and who is `near` it. With no name, the list (`people`): his directory's people and organizations and everyone with a page, closest first, unjudged last; with `query`, those it matches, and `others` (people his Contacts",
    "name or Life inferred, near it). Old chats: `read_chats` (`who`).",
  ].join(" ");
}

/** A picture's id: its original bytes' digest (`pictureIdOf`); nothing else names a file. */
const PICTURE_ID = /^[0-9a-f]{32}$/;
/** At most this many pictures in one call. */
const MAX_IDS = 64;

/** The kept pictures `ids` name, as base64 JPEGs, and the ids no picture is kept for (gone since, or never kept). */
function readPersonPictures(ids: readonly string[]) {
  const pictures: { data: string; id: string; mime: "image/jpeg" }[] = [];
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    try {
      const data = readFileSync(
        join(PERSON_PICTURES, pictureFileOf(id))
      ).toString("base64");
      pictures.push({ data, id, mime: "image/jpeg" });
    } catch {
      missing.push(id);
    }
  }
  return { missing, pictures };
}

export const MEMORY_READ_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({ query: z.string().min(2).max(500), ...range }),
    name: "search",
    run: ({ query, ...rest }, call) => searchInWorker(query, rest, call.reader),
    says: "Find anything by its words or topic (a message about a flat, a talk about a trip) in his memory (episodes; observations, each saying who spoke when not him; units), recorded words, chats and mail (no newsletters, the newest 5 thread-days; the last 90 days by default) and Apple Notes versions holding all the words (any age); `from`/`to` bound every section; one cut at 12 says so. Returns cited passages with ids; `fetch` one for more. How he or someone is: `read_people_and_organizations` first.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: FetchArgs,
    name: "fetch",
    run: (a, { server }) => openFetched(a, server),
    says: [
      [
        "Open by id: a conversation or unit another tool cited (a page of turns), a matter (`matter_…`) or its thread (`<id>/thread`), an observation (`obs_…`), an episode (`ep_…`), an appointment (`apt_…`), a message (`msg:<source>|<id>`), a chat (`chat:<source>|<chat>`),",
        "a file's reading (`file:<ref>`), payments (`payments-days:<from>/<to>`), a paid card's slip (`payment-slip:<id>`), a person's read part, or a page: `ask/<name>`, a card's part, or `ask/<tool>`, a tool's full answer and rules. A card's `life:<ref>` links are these refs. `at`/`until` cut a recording to a span. Each id's answer: `fetch(\"ask/fetch\")`.",
      ].join(" "),
      [
        "Open by id: a conversation or a unit (chat, mail) another tool cited, in full (who spoke and the words, a page of turns at a time; an ask's `ref` (a turn) opens its conversation as it is now, 5 turns before his words), or a part of a read: the ref a person read ends with under Next reads (`person:ana/year/2024`), an ask page (`ask/<name>`: how to ask a card's part), a matter (`matter_…`), a matter's thread (`<matter id>/thread`, JSON: `thread`, its lines in time order, each",
        "with `at`, `day`, `kind` (message, call, voice, quote: the line a fact cites, with `channel`, `speaker` (a party), `facts` (the observations citing it), `open` (the link into its app)",
        "and a call's `span` (`at`, `until`: its recording's cut); moment (an episode); payment (`amount`, `currency`, `category`, `payment` id, its `episode`); event (an appointment Life added, `start`); todo_item; life (Life's change to his list)), `text` and `ref` (what `fetch` opens; a moment, a",
        "to-do item and Life's change carry `step` instead, their matter step's id); the newest 30 lines by whole days, `nextBefore` pages back with `<id>/thread/before/<day>`), an observation (`obs_…`), an episode (`ep_…`, its line, what came of it and its units to fetch), an appointment Life added to his calendar (`apt_…`, as `read_appointments` gives it), a message (`msg:<source>|<message id>`, as `read_chats` gives them), a chat (`chat:<source>|<chat>`: its name, source and `read_chats`' newest page of it),",
        "what Life read off a file (`file:<ref>`), or his payments of some days (`payments-days:<from>/<to>`, as `read_payments` shows",
        "them), or a paid payment card's slip (`payment-slip:<card id>`, JSON: `slips`, the images in his Photos that may be its bank's slip, each `{path, at, amount, savedBy?}`, and `why` when there are none yet), each opened with `id` alone (no `fromTurn`, no `limit`). A card's `life:<ref>` links are these refs. To link the owner straight into his Life app from outside Life, use the returned `deepLink` or `life://open?ref=<url-encoded ref>[&kind=<kind>]` (or a screen link:",
        "`life://open?screen=thread`, `pendant`, `settings`, or `voices`). `at` and `until` cut a recording (a conversation, a voice unit or a turn ref, which then opens at their first turn) to that span, such as a call's exact one: the turns that overlap it, a turn crossing an edge kept to its words wholly inside (by the voice server's word timings; none without them).",
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ date: Day }),
    name: "read_day",
    run: ({ date }) => day(date),
    says: "To plan a day (a week: one call per day), review a past one, or see what is due: everything on one day, with ids. Birthdays of that day and the next 7 (name, date, days left, age); what is due, most pressing first (to-dos, promises and list items of that day or up to a week late, waiting items on their day, undated ones and replies he owes the day after and 3 days after); its episodes; recorded conversations with their chapters; matters that ended (Done); key observations; chat and mail units.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      before: Day.optional().describe(
        "Page back: only the evidence older than this day"
      ),
      name: z.string().optional().describe("Name, alias or id"),
      query: z
        .string()
        .min(1)
        .optional()
        .describe("With no name: the people and organizations it matches"),
    }),
    name: "read_people_and_organizations",
    run: ({ name, before, query }) =>
      readPeopleAndOrganizations(name, { before, query }),
    says: [
      'Before he meets, calls or writes to someone, and for any question about a person or an organization. With `name` (a name, alias or id): who they are, how close, what of theirs needs him, how to reach them, their details, how each writes to the other (draft his messages to them in it), their open matters and what Life knows of them, within about 6,000 characters, older parts by `before` and `fetch`. With no name: the list, closest first; `query` narrows it. Old chats: `read_chats` (`who`). Fields: `fetch("ask/read_people_and_organizations")`.',
      peopleAndOrganizationsPage,
    ],
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      name: z.string().min(1).describe("Area or project id or name"),
    }),
    name: "read_area_page",
    run: ({ name }) => area(name),
    says: "For a project or a part of his life (a business, the house, health): its area page and its latest observations. A project's id or name reads its area, after the project's line; a name that is neither lists the ids.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      before: z.iso
        .datetime({ offset: true })
        .optional()
        .describe("Page back: only messages before this instant"),
      chat: z.string().optional().describe("A chat id"),
      who: z.string().optional().describe("A name, alias or handle"),
      ...range,
    }),
    name: "read_chats",
    run: (a) => chatsOf(a),
    says: "Read chats (WhatsApp, Telegram, LINE, Instagram, iMessage, messages deleted for everyone included), as far back as the archive goes. `who` (a person or handle: their 1:1 chats and what they wrote in groups; a chat's title: that chat) or `chat`: the latest 200 messages from `from` (without it, all of `who`'s, 7 days of a `chat`); `before` pages back. A `who` that is one person opens with their communication style: draft in it. Read the thread before drafting a reply. By words: `search`.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      at: z.string().optional().describe("ISO instant or YYYY-MM-DD"),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
      place: z.string().optional(),
      radiusM: z.number().min(1).optional(),
      ...range,
    }),
    name: "read_places_visited",
    run: (a) => placesOf(a),
    says: "Where the owner was, from his phone's location history, over the whole history. `at` an instant or a date, or `place` (part of a name), or `latitude`+`longitude` (+`radiusM`; you supply the coordinates). Each stay lists the conversations recorded during it; who he was with: `read_day`.",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({ id: z.string().describe("obs_…") }),
    name: "read_observation",
    run: async ({ id }) => {
      const obs = await readObservation(id);
      const deepLink = deepLinkOf(id);
      return deepLink ? { ...obs, deepLink } : obs;
    },
    says: "To check one fact a tool cited (obs_ id): the observation with its evidence (JSON): the observation and its status, source, speaker and quote, who it is about now, corrections, supersessions, the pages citing it, its `deepLink` into the Life app, and how to read the source (`fetch`, `read_chats`).",
    surfaces: ["connector", "reads"],
  }),
  connectorTool({
    access: "read",
    input: z.object({
      ids: z.array(z.string().regex(PICTURE_ID)).min(1).max(MAX_IDS),
    }),
    isHisOnly: true,
    name: "read_person_pictures",
    run: async (a) => readPersonPictures(a.ids),
    says: `His token only. The pictures people and organizations show (JSON), by the picture ids a party carries (\`picture.id\`, in \`read_matters\`, \`read_matter\`, \`read_inbox\`), at most ${MAX_IDS}: \`pictures\` (\`id\`, \`mime\`, \`data\`: a 216 px JPEG as base64) and \`missing\` (ids with no picture now: read the party again).`,
    surfaces: ["connector"],
  }),
];
