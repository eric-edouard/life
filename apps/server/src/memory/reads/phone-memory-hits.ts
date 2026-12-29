import { z } from "zod";

import type { Embedder } from "../../core/embedder";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import { messageRefOf } from "../corrections/deletions";
import { readMatterNames } from "../matters/matter-index-reads";
import { readMatterTitles } from "../matters/matter-titles";
import type { People } from "../people/read-people";
import { chatRefOf } from "../refs/refs";
import { namedSenderOf } from "../search/chat-hits";
import { clipFlat, excerptOf } from "../search/excerpt";
import { startsWords } from "../search/text-match";
import { embedderNow, embedQuery, readNearestGroups } from "../search/vectors";
import { readPassageCandidates, readPassages } from "../units/passages";
import { enabledSources, kindOf } from "../units/sources";
import { contentHash, unitTitle } from "../units/units";
import type { HiddenVisibilityNow } from "./hidden-visibility";

// What Life's memory holds for his phone's Search beside chats (Messaging's own): the matters and projects he can name, his
// mail, notes and photos. The one place their hits leave memory for a screen, so what he hid in Life is refused here,
// before any is counted or cut to a limit.

const PhoneMemoryKind = z.enum(["mail", "note", "photo"]);
export type PhoneMemoryKind = z.infer<typeof PhoneMemoryKind>;

const PhoneMemoryHit = z.object({
  at: z.string(),
  /** What it is one of (a mail's thread, a note's versions): two hits of one group are one result. */
  group: z.string(),
  /** The message's ref, which opens it. */
  id: z.string(),
  kind: PhoneMemoryKind,
  /** Who a mail is from, or to when he wrote it, when Life knows them. */
  personRef: z.string().optional(),
  /** What a row shows: the whole text never leaves the worker that read it. */
  snippet: z.string(),
  title: z.string(),
  who: z.string().optional(),
});
type PhoneMemoryHit = z.infer<typeof PhoneMemoryHit>;

/** `isMeaningDown`: the embedder gave no answer, so nothing was looked for. */
export const PhoneMemoryHits = z.object({
  hits: z.array(PhoneMemoryHit),
  isMeaningDown: z.literal(true).optional(),
});

export const PhoneNameHit = z.object({
  at: z.string(),
  id: z.string(),
  isClosed: z.literal(true).optional(),
  kind: z.enum(["matter", "project"]),
  snippet: z.string(),
  title: z.string(),
});
export type PhoneNameHit = z.infer<typeof PhoneNameHit>;

export type PhoneMemoryVisibility = Pick<
  HiddenVisibilityNow,
  "hidden" | "isMatterIdHidden" | "isPersonHidden" | "isRefHidden" | "resolvers"
>;

type Names = Pick<People, "names" | "resolve">;

const SNIPPET_MAX = 160;
const TITLE_MAX = 80;

/** How many of a ranking are read at a time, until enough of them show. */
const READ_AT_A_TIME = 40;

/** The sources of each kind. An imported assistant's chats are his writing too, but no note. */
const sourcesOf = (kind: PhoneMemoryKind) =>
  enabledSources()
    .filter((s) =>
      kind === "note"
        ? s.kind === "own_writing" && s.imported !== true
        : s.kind === (kind === "photo" ? "photos" : "mail")
    )
    .map((s) => s.name);

/** Everyone a message names: its sender, a mail's recipients, whom a photo shows (by the address and by the name Photos gives: either may be the one Life knows). */
const handlesOf = (e: SourceEvent) => [
  ...(e.fromMe ? [] : [e.sender]),
  ...(e.recipients ?? []),
  ...(e.photo?.pictured.flatMap((p) =>
    p.handle === undefined ? [p.name] : [p.handle, p.name]
  ) ?? []),
];

/**
 * Whether he hid what this message is of: someone who wrote, received or stands in it, its thread, or a matter resting
 * on it. A mail he sent whose recipients an older reader never kept may be to anyone he hid, so it stays out while
 * someone is.
 */
export function isMessageHidden(
  e: SourceEvent,
  v: PhoneMemoryVisibility,
  { resolve }: Pick<People, "resolve">
) {
  const { chats, matters, people } = v.hidden;
  if (chats.size + matters.size + people.size === 0) {
    return false;
  }
  const ref = messageRefOf(e.source, e.id);
  return (
    v.isRefHidden(ref) ||
    v.isRefHidden(chatRefOf(e.source, e.chat)) ||
    v.resolvers.isStepOnHiddenMatter?.(ref) === true ||
    handlesOf(e).some((h) => v.isPersonHidden(resolve(h, e.source))) ||
    (people.size > 0 &&
      kindOf(e.source) === "mail" &&
      e.fromMe &&
      e.recipients === undefined)
  );
}

/** A mail or a note without the title its text opens with. */
const bodyOf = ({ chatName, text }: SourceEvent) => {
  const said = redact(text.trimStart());
  const title = chatName === undefined ? undefined : redact(chatName);
  return title !== undefined && said.startsWith(title)
    ? said.slice(title.length).trimStart()
    : said;
};

/** Whom a mail is with: its sender, or the first he wrote it to. */
function partyOf(e: SourceEvent, people: Names) {
  const handle = e.fromMe ? e.recipients?.[0] : e.sender;
  if (handle === undefined) {
    return {};
  }
  const ref = people.resolve(handle, e.source);
  const name = e.fromMe
    ? ((ref === null ? undefined : people.names.get(ref)) ?? handle)
    : namedSenderOf(e, people);
  return {
    ...(ref !== null && ref.startsWith("person:") ? { personRef: ref } : {}),
    who: e.fromMe ? `To ${name}` : name,
  };
}

/** One result a mail thread, a note (its versions are passages of their own) or a photo: the first its ranking gives. */
const sameOf = (kind: PhoneMemoryKind, e: SourceEvent) =>
  kind === "photo" ? `${e.source}|${e.id}` : `${e.source}|${e.chat}`;

function hitOf(
  kind: PhoneMemoryKind,
  e: SourceEvent,
  people: Names,
  words: string
): PhoneMemoryHit {
  const at = {
    at: e.at,
    // A thread without an id is named by its subject, which he may have cut: its words never go out.
    group: contentHash(sameOf(kind, e)),
    id: messageRefOf(e.source, e.id),
    kind,
  };
  if (kind === "photo") {
    const { caption, description, place } = e.photo ?? {};
    return {
      ...at,
      snippet: excerptOf(redact(e.text), words, SNIPPET_MAX),
      title: clipFlat(
        redact(
          caption ??
            description ??
            place ??
            (e.photo?.video ? "Video" : "Photo")
        ),
        TITLE_MAX
      ),
    };
  }
  return {
    ...at,
    snippet: excerptOf(bodyOf(e), words, SNIPPET_MAX),
    title: clipFlat(redact(unitTitle(e)), TITLE_MAX),
    ...(kind === "mail" ? partyOf(e, people) : {}),
  };
}

/** The best of `ids` he may see, read in their order until `limit` of them show. */
function shownOf(
  kind: PhoneMemoryKind,
  sources: readonly string[],
  ids: readonly string[],
  limit: number,
  isShown: (e: SourceEvent) => boolean
) {
  const shown = new Map<string, SourceEvent>();
  for (let i = 0; i < ids.length && shown.size < limit; i += READ_AT_A_TIME) {
    const slice = ids.slice(i, i + READ_AT_A_TIME);
    const byId = new Map(
      readPassages({}, false, undefined, slice, sources).map((p) => [p.id, p])
    );
    for (const id of slice) {
      const e = byId.get(id)?.events[0];
      if (e && shown.size < limit && isShown(e)) {
        const same = sameOf(kind, e);
        shown.set(same, shown.get(same) ?? e);
      }
    }
  }
  return [...shown.values()];
}

/**
 * His mail, notes and photos for `words`, `limit` of each at most: those holding every word, newest first, or with
 * `byMeaning` those nearest in meaning.
 */
export async function readPhoneMemoryHits(
  words: string,
  {
    byMeaning,
    embedder = embedderNow(),
    limit,
    people,
    visibility,
  }: {
    byMeaning: boolean;
    embedder?: Embedder | null;
    limit: number;
    people: Names;
    visibility: PhoneMemoryVisibility;
  }
): Promise<z.infer<typeof PhoneMemoryHits>> {
  if (byMeaning && !embedder) {
    return { hits: [] };
  }
  const vector = byMeaning
    ? (await embedQuery(words, embedder)).vector
    : undefined;
  if (byMeaning && !vector) {
    return { hits: [], isMeaningDown: true };
  }
  const found = (["mail", "note", "photo"] as const).map((kind) => {
    const sources = sourcesOf(kind);
    return {
      kind,
      sources,
      ...readPassageCandidates(
        words,
        {},
        false,
        undefined,
        vector !== undefined,
        sources
      ),
    };
  });
  const hashesOf = (kind: PhoneMemoryKind) =>
    found.find((f) => f.kind === kind)?.hashes ?? [];
  const near = readNearestGroups(vector, {
    mail: hashesOf("mail"),
    note: hashesOf("note"),
    photo: hashesOf("photo"),
  });
  const holds = startsWords(words);
  return {
    hits: found.flatMap(({ held, kind, sources }) =>
      shownOf(
        kind,
        sources,
        byMeaning ? near[kind] : held,
        limit,
        (e) =>
          !isMessageHidden(e, visibility, people) &&
          (byMeaning || holds(`${e.chatName ?? ""} ${e.text}`))
      ).map((e) => hitOf(kind, e, people, words))
    ),
  };
}

/** Matters read past those a hidden source leaves nothing of, as `readLatestMatterChanges` does. */
const READ_PAST = 4;

/** The matters, any state, and projects `words` name, `limit` of each at most: by title first, then by a matter's goal; open before closed, newest first. */
export async function readPhoneNameHits(
  words: string,
  limit: number,
  people: People,
  visibility: Pick<PhoneMemoryVisibility, "isMatterIdHidden">
): Promise<PhoneNameHit[]> {
  const holds = startsWords(words);
  const matching = readMatterNames(deletionsNow())
    .filter(
      (m) =>
        holds(`${m.title ?? ""} ${m.goal}`) &&
        !visibility.isMatterIdHidden(m.id)
    )
    .toSorted(
      (a, b) =>
        Number(holds(b.title ?? b.goal)) - Number(holds(a.title ?? a.goal)) ||
        Number(a.status === "closed") - Number(b.status === "closed")
    )
    .slice(0, limit * READ_PAST);
  // One that rests on a hidden source alone has no name here.
  const shown = await readMatterTitles(
    matching.map((m) => m.id),
    people
  );
  const matters = matching
    .filter((m) => shown.has(m.id))
    .slice(0, limit)
    .map((m) => ({
      at: m.at,
      id: m.id,
      ...(m.status === "closed" ? { isClosed: true as const } : {}),
      kind: "matter" as const,
      snippet: excerptOf(
        redact(m.title === undefined ? "" : m.goal),
        words,
        SNIPPET_MAX
      ),
      title: clipFlat(redact(m.title ?? m.goal), TITLE_MAX),
    }));
  const projects = people.truth.projects
    .filter((p) => holds(p.name))
    .slice(0, limit)
    .map((p) => ({
      at: "",
      id: `project:${p.id}`,
      kind: "project" as const,
      snippet: "",
      title: clipFlat(p.name, TITLE_MAX),
    }));
  return [...matters, ...projects];
}
