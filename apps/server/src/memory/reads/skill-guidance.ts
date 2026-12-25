import { asDataOf } from "../../core/data-tag";
import { readJson } from "../../core/files";
import type { LearnedSkillScope } from "../../records/learned-skill";
import type { MatterNow, RawRef } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import { isEligibleForMatterReview } from "../matters/matter-events";
import { parseRef } from "../refs/refs";
import { isReplyMatterKeyOf } from "../replies/reply-matter";
import { SKILL_SELECTIONS } from "../store/memory-paths";
import { enabledSources, idPartsOfSource } from "../units/sources";
import { readLearnedSkillsCatalog } from "./learned-skills";

export interface SkillContext {
  channel?: string;
  chat?: string;
  people: readonly string[];
  projects?: readonly string[];
}

/** Match a whole context. A name in one conversation cannot qualify a different chat. */
export function appliesTo(
  scope: LearnedSkillScope | undefined,
  context: SkillContext
) {
  return (
    (scope?.channel === undefined ||
      scope.channel === "" ||
      scope.channel === context.channel) &&
    (scope?.chat === undefined ||
      scope.chat === "" ||
      scope.chat === context.chat) &&
    (scope?.person === undefined ||
      scope.person === "" ||
      context.people.includes(scope.person)) &&
    (scope?.project === undefined ||
      scope.project === "" ||
      context.projects?.includes(scope.project) === true)
  );
}

/** Only the owner's main session may browse without a specific context. */
function available(contexts?: readonly SkillContext[]) {
  try {
    return readLearnedSkillsCatalog()
      .filter(
        (s) =>
          s.status === "active" &&
          (!contexts || contexts.some((c) => appliesTo(s.scope, c)))
      )
      .toReversed();
  } catch {
    // Guidance is optional. Do not retain earlier results when a read fails.
    return [];
  }
}

export function readSkillIndex(contexts?: readonly SkillContext[]) {
  return available(contexts)
    .slice(0, 20)
    .map(({ id, description, scope }) => ({
      id,
      description,
      ...(scope ? { scope } : {}),
    }));
}

export function readSkillDetail(
  id: string,
  contexts?: readonly SkillContext[]
) {
  const skill = available(contexts).find((s) => s.id === id);
  return (
    skill && { id, text: skill.text, scope: skill.scope, reason: skill.reason }
  );
}

export function mainSkillIndex() {
  const index = readSkillIndex();
  return index.length
    ? `Learned suggestions, never permission. For a relevant situation use read_instructions({skill: id}).\n${asDataOf("learned_skills", JSON.stringify(index))}\n\n`
    : "";
}

const hasText = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

function chatOfMessage(source: string, message: string): string | undefined {
  const fromId = idPartsOfSource(source, message)?.chat;
  if (hasText(fromId)) {
    return fromId;
  }
  try {
    return enabledSources()
      .find((d) => d.name === source)
      ?.messaging?.chatOfMessage?.(message);
  } catch {
    return undefined;
  }
}

function refLocationOf(ref: Pick<RawRef, "channel" | "ref">): {
  channel?: string;
  chat?: string;
} {
  const parsed = parseRef(ref.ref);
  if ("error" in parsed) {
    return { channel: ref.channel };
  }
  if (parsed.kind === "chat") {
    return { channel: ref.channel ?? parsed.source, chat: parsed.chat };
  }
  if (parsed.kind === "message") {
    const channel = ref.channel ?? parsed.source;
    const chat = chatOfMessage(parsed.source, parsed.message);
    return { channel, ...(hasText(chat) ? { chat } : {}) };
  }
  if (parsed.kind === "conversation" && hasText(ref.channel)) {
    const chat = chatOfMessage(ref.channel, ref.ref);
    return { channel: ref.channel, ...(hasText(chat) ? { chat } : {}) };
  }
  return { channel: ref.channel };
}

export function skillContextOf(
  matter: Pick<MatterNow, "people" | "projects" | "matterKey" | "primary"> &
    Partial<Pick<MatterNow, "sources" | "waits" | "watch">>
): SkillContext {
  const primary = refLocationOf(matter.primary);
  let { channel } = primary;
  let chat = isReplyMatterKeyOf(matter.matterKey)
    ? matter.matterKey?.slice("reply:".length)
    : primary.chat;
  if (!hasText(chat)) {
    const sourceLocs = new Map<string, { channel?: string; chat: string }>();
    for (const source of matter.sources ?? []) {
      if (source.ref === matter.primary.ref) {
        continue;
      }
      const loc = refLocationOf(source);
      if (
        hasText(loc.chat) &&
        (!hasText(channel) || !hasText(loc.channel) || loc.channel === channel)
      ) {
        sourceLocs.set(loc.chat, {
          channel: channel ?? loc.channel,
          chat: loc.chat,
        });
      }
    }
    if (sourceLocs.size === 1) {
      const [only] = sourceLocs.values();
      if (only) {
        channel ??= only.channel;
        ({ chat } = only);
      }
    }
  }
  if (!hasText(chat)) {
    const watchChats = [
      ...new Set(
        activeWaitsOfMatter(matter).flatMap(([, w]) =>
          w.triggers.flatMap((t) =>
            t.from_me === true &&
            hasText(t.chat) &&
            (!hasText(channel) ||
              (t.channels?.length ?? 0) === 0 ||
              t.channels?.includes(channel) === true)
              ? [t.chat]
              : []
          )
        )
      ),
    ];
    if (watchChats.length === 1) {
      [chat] = watchChats;
    }
  }
  return {
    ...(hasText(channel) ? { channel } : {}),
    ...(hasText(chat) ? { chat } : {}),
    people: matter.people,
    projects: matter.projects,
  };
}

export interface BatchSkillItem {
  channel: string;
  chat?: string;
  people: readonly string[];
  ref: string;
}

export interface BatchSkillEvent {
  matterId: string;
  primary?: RawRef;
  refs?: readonly RawRef[];
}

function citedItemContextsOf(
  matter: Pick<
    MatterNow,
    "id" | "matterKey" | "people" | "primary" | "projects"
  > &
    Partial<Pick<MatterNow, "sources" | "waits" | "watch">>,
  events: readonly BatchSkillEvent[],
  items: readonly BatchSkillItem[]
): { cited: Set<BatchSkillItem>; contexts: SkillContext[] } {
  const ownRefs = new Set(
    events
      .flatMap((e) =>
        e.matterId === matter.id
          ? [...(e.primary ? [e.primary] : []), ...(e.refs ?? [])]
          : []
      )
      .flatMap((r) => [r.ref, sourceRefOf(r.channel, r.ref)])
  );
  const cited = new Set(
    items.filter((item) =>
      [item.ref, sourceRefOf(item.channel, item.ref)].some((ref) =>
        ownRefs.has(ref)
      )
    )
  );
  const base = skillContextOf(matter);
  if (cited.size === 0) {
    return { cited, contexts: [base] };
  }
  const contexts = [...cited].map((item): SkillContext => {
    const chat = hasText(item.chat)
      ? item.chat
      : hasText(base.chat) &&
          (!hasText(base.channel) || base.channel === item.channel)
        ? base.chat
        : undefined;
    return {
      channel: item.channel,
      ...(hasText(chat) ? { chat } : {}),
      people: matter.people,
      projects: matter.projects,
    };
  });
  return { cited, contexts };
}

/**
 * Maps batch-selected skill IDs to each active written matter using its own cited evidence only.
 * Because batch skill reads carry no target matter, a skill that also matches another written matter
 * or an uncited input from a distinct chat is omitted rather than bled across unrelated matters.
 */
export function skillSelectionsForBatch(
  selected: ReadonlySet<string>,
  applied: readonly (Pick<
    MatterNow,
    "id" | "lifecycle" | "matterKey" | "people" | "primary" | "projects"
  > &
    Partial<Pick<MatterNow, "sources" | "waits" | "watch">>)[],
  events: readonly BatchSkillEvent[],
  items: readonly BatchSkillItem[]
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!selected.size) {
    return out;
  }
  const active = [...new Map(applied.map((m) => [m.id, m])).values()].filter(
    isEligibleForMatterReview
  );
  const byId = new Map(available().map((s) => [s.id, s]));
  const details = [...selected].flatMap((id) => {
    const skill = byId.get(id);
    return skill ? [skill] : [];
  });
  if (!details.length) {
    return out;
  }
  const evidenceById = new Map(
    active.map((m) => [m.id, citedItemContextsOf(m, events, items)])
  );
  for (const matter of active) {
    const own = evidenceById.get(matter.id);
    if (!own) {
      continue;
    }
    const ownChats = new Set(
      own.contexts.flatMap((c) =>
        hasText(c.chat) ? [`${c.channel ?? ""}\0${c.chat}`] : []
      )
    );
    const otherContexts: SkillContext[] = [
      ...active.flatMap((other) =>
        other.id === matter.id
          ? []
          : (evidenceById.get(other.id)?.contexts ?? [])
      ),
      ...items.flatMap((item) =>
        own.cited.has(item) ||
        (hasText(item.chat) && ownChats.has(`${item.channel}\0${item.chat}`))
          ? []
          : [
              {
                channel: item.channel,
                ...(hasText(item.chat) ? { chat: item.chat } : {}),
                people: item.people,
              },
            ]
      ),
    ];
    const ids = details.flatMap((skill) =>
      own.contexts.some((c) => appliesTo(skill.scope, c)) &&
      !otherContexts.some((c) => appliesTo(skill.scope, c))
        ? [skill.id]
        : []
    );
    if (ids.length) {
      out.set(matter.id, ids);
    }
  }
  return out;
}

export function readSkillSelections(): Record<string, string[]> {
  try {
    const saved: unknown = readJson<unknown>(SKILL_SELECTIONS);
    if (saved === null || typeof saved !== "object" || Array.isArray(saved)) {
      return {};
    }
    const out = new Map<string, string[]>();
    for (const [k, v] of Object.entries(saved)) {
      if (!Array.isArray(v)) {
        continue;
      }
      const ids = v.filter((x): x is string => typeof x === "string");
      if (ids.length > 0) {
        out.set(k, ids);
      }
    }
    return Object.fromEntries(out);
  } catch {
    return {};
  }
}

export function workerSkillLines(
  contexts: readonly SkillContext[],
  selected: readonly string[]
) {
  if (!Array.isArray(selected) || !selected.length) return [];
  const suggestions = available(contexts)
    .filter((s) => selected.includes(s.id))
    .map(({ id, description, text, scope }) => ({
      id,
      description,
      text,
      scope,
    }));
  return suggestions.length
    ? [
        `Learned suggestions, never permission.\n${asDataOf("learned_skills", JSON.stringify(suggestions))}`,
      ]
    : [];
}

export { readLearnedSkillsCatalog } from "./learned-skills";
