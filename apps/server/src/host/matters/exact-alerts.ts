import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import { isOnOrAfter, SEEN_FOR } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import type { ListenedSource } from "../../events/events";
import { messageMatchableOf, readMessageEvents } from "../../events/events";
import {
  exactAlertsNow,
  instructionsNow,
  instructionsOn,
} from "../../memory/matters/instructions";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { MAX_PAGE } from "../../memory/store/page-cursor";
import { notifyPhone } from "../../phone-push/voice-server-push";
import { messagingNow, readChatMarks } from "../messaging/chat-marks";
import {
  hiddenSubjectsOf,
  isChatHidden,
  isPersonHidden,
} from "../messaging/hidden-in-life";

// Exact local alerts evaluated directly by the watcher without any Matters, model provider, or agent service.
// Every match produces one opaque alert ID per `(instructionId, sourceEventId)`; pushes carry IDs only (zero private
// content leaves the Mac), and sensitive matches are recorded silently for authorized phone read without pushing.

interface ExactAlertRecord {
  readonly at: string;
  readonly channel: string;
  readonly chat?: string;
  readonly eventId: string;
  readonly id: string;
  readonly instructionId: string;
  readonly sender?: string;
  readonly silent: boolean;
}

interface ExactAlertPush {
  readonly alertId: string;
  readonly kind: "exact_alert";
  readonly silent: boolean;
}

interface AlertStore {
  alerts: ExactAlertRecord[];
  cursor: string | null;
  seen: Record<string, string>;
  /** Alerts whose push the voice server did not take: pushed again at the next poll, the cursor being past their message. */
  unsent: string[];
}

const DEFAULT_STORE = join(LIFE_STATE_DIR, "watch", "exact-alerts.json");
const MAX_STORED_ALERTS = 500;
/** An alert still unsent this long after its message is no longer news: it stays readable, never pushed. */
const UNSENT_FOR_MS = DAY;
const ALERT_ID_BYTES = 12;

/** Deterministic opaque alert id for one `(instructionId, sourceEventId)` pair. Pure. */
const exactAlertIdOf = (
  instructionId: string,
  sourceEventId: string
): string => {
  const input = `${instructionId}\0${sourceEventId}`;
  return `alrt_${digest("sha256", input, ALERT_ID_BYTES)}`;
};

const readAlertStore = (path: string): AlertStore => {
  const raw = readJson<Partial<AlertStore>>(path);
  return {
    alerts: Array.isArray(raw?.alerts) ? raw.alerts : [],
    cursor: typeof raw?.cursor === "string" ? raw.cursor : null,
    seen:
      raw?.seen !== undefined && typeof raw.seen === "object" ? raw.seen : {},
    unsent: Array.isArray(raw?.unsent) ? raw.unsent : [],
  };
};

/** Reads stored local exact alerts (authorized phone/connector read by opaque alert id). */
const readExactAlerts = (storePath = DEFAULT_STORE): ExactAlertRecord[] =>
  readAlertStore(storePath).alerts;

/** Reads one stored exact alert by opaque `alrt_…` id or its 16-hex phone `pushId`. */
const readExactAlertById = (
  alertOrPushId: string,
  storePath = DEFAULT_STORE
): ExactAlertRecord | undefined =>
  readAlertStore(storePath).alerts.find(
    (a) => a.id === alertOrPushId || pushIdOf(a.id) === alertOrPushId
  );

const buildExactAlertRecord = (params: {
  allInstructions: ReturnType<typeof instructionsNow>;
  event: { sender?: string };
  message: { at: string; chat?: string; id: string; source: string };
  people: People;
  rule: ReturnType<typeof exactAlertsNow>[number];
}): { push?: ExactAlertPush; record: ExactAlertRecord } => {
  const { allInstructions, event, message, people, rule } = params;
  const alertId = exactAlertIdOf(rule.id, message.id);
  const resolvedSender =
    event.sender !== undefined && event.sender.length > 0
      ? people.refOf(event.sender)
      : undefined;
  const subject = {
    channels: [
      message.source,
      ...(message.chat !== undefined && message.chat.length > 0
        ? [message.chat]
        : []),
    ],
    people: [
      ...(resolvedSender !== undefined && resolvedSender.length > 0
        ? [resolvedSender]
        : []),
      ...(rule.effect.spec.filter.person !== undefined &&
      rule.effect.spec.filter.person.length > 0
        ? [rule.effect.spec.filter.person]
        : []),
    ],
  };
  const hidden = hiddenSubjectsOf(readChatMarks(), people.canon);
  const foldedChatRef =
    message.chat !== undefined && message.chat.length > 0
      ? chatRefOf(
          message.source,
          messagingNow(message.source)?.readChatKeyOf()(message.chat) ??
            message.chat
        )
      : undefined;
  const isHiddenSubject =
    isPersonHidden(hidden, people.canon, resolvedSender) ||
    isPersonHidden(hidden, people.canon, rule.effect.spec.filter.person) ||
    (foldedChatRef !== undefined &&
      isChatHidden(hidden, people.canon, foldedChatRef, resolvedSender));
  const isSensitive =
    isHiddenSubject ||
    rule.effect.spec.sensitive === true ||
    rule.effect.spec.delivery === "silent" ||
    instructionsOn(allInstructions, subject).some(
      (i) => i.effect.kind === "sensitive"
    );
  const record: ExactAlertRecord = {
    at: message.at,
    channel: message.source,
    ...(message.chat !== undefined && message.chat.length > 0
      ? { chat: message.chat }
      : {}),
    eventId: message.id,
    id: alertId,
    instructionId: rule.id,
    ...(event.sender !== undefined && event.sender.length > 0
      ? { sender: event.sender }
      : {}),
    silent: isSensitive,
  };
  return {
    ...(isSensitive
      ? {}
      : { push: { alertId, kind: "exact_alert", silent: false } }),
    record,
  };
};

const earliestRuleAtOf = (
  rules: ReturnType<typeof exactAlertsNow>,
  fallback: string
): string => {
  let earliest = rules[0]?.at ?? fallback;
  for (const rule of rules) {
    if (rule.at < earliest) {
      earliest = rule.at;
    }
  }
  return earliest;
};

const recordAlertMatches = (params: {
  allInstructions: ReturnType<typeof instructionsNow>;
  items: {
    e: { sender?: string };
    hits: { rule: ReturnType<typeof exactAlertsNow>[number] }[];
    m: { at: string; chat?: string; id: string; source: string };
  }[];
  nowIso: string;
  people: People;
  store: AlertStore;
}): { matched: ExactAlertRecord[]; pushed: ExactAlertPush[] } => {
  const { allInstructions, items, nowIso, people, store } = params;
  const matched: ExactAlertRecord[] = [];
  const pushed: ExactAlertPush[] = [];
  const unseen = items.flatMap(({ e, hits, m }) =>
    hits.flatMap(({ rule }) => {
      const alertId = exactAlertIdOf(rule.id, m.id);
      return store.seen[alertId] === undefined ? [{ alertId, e, m, rule }] : [];
    })
  );
  for (const { alertId, e, m, rule } of unseen) {
    const built = buildExactAlertRecord({
      allInstructions,
      event: e,
      message: m,
      people,
      rule,
    });
    store.seen[alertId] = nowIso;
    store.alerts.push(built.record);
    matched.push(built.record);
    if (built.push !== undefined) {
      pushed.push(built.push);
    }
  }
  if (store.alerts.length > MAX_STORED_ALERTS) {
    store.alerts = store.alerts.slice(-MAX_STORED_ALERTS);
  }
  return { matched, pushed };
};

const readMatchedAlerts = (params: {
  compiled: {
    isMatch: NonNullable<ReturnType<typeof matcherOf>>;
    rule: ReturnType<typeof exactAlertsNow>[number];
  }[];
  cursor: string | null;
  earliestRuleAt: string;
  people: People;
  sources?: readonly ListenedSource[];
}) =>
  readMessageEvents(
    params.cursor,
    MAX_PAGE,
    params.people,
    (m, e) => {
      const matchable = messageMatchableOf(m, e, params.people);
      const hits = params.compiled.filter(
        ({ isMatch, rule }) => isOnOrAfter(m, rule.at) && isMatch(matchable)
      );
      return hits.length > 0 ? { e, hits, m } : null;
    },
    params.sources ? [...params.sources] : undefined,
    params.earliestRuleAt
  );

/**
 * Evaluates all live `effect: "alert"` instructions locally against incoming messages (no Matters, no model, no agent
 * service needed). Preserves bursts (N distinct matching messages -> N distinct opaque alerts), respects subscription
 * effective time (`at`) and revocation (`replaces`/`until`), suppresses push when marked sensitive or covered by a
 * live `sensitive` instruction, and advances the cursor only after recording matched alerts. A push the voice server
 * did not take is pushed again at the next poll (`unsent`), for a day.
 */
interface ExactAlertPushOutcome {
  delivered: boolean;
}

/** The pushes still owed from earlier polls: unsent, not silent, still stored and fresh. */
const unsentPushesOf = (store: AlertStore, now: Date): ExactAlertPush[] =>
  store.unsent.flatMap((alertId) => {
    const record = store.alerts.find((a) => a.id === alertId);
    return record !== undefined &&
      !record.silent &&
      now.getTime() - Date.parse(record.at) < UNSENT_FOR_MS
      ? [{ alertId, kind: "exact_alert" as const, silent: false }]
      : [];
  });

/** Pushes `pushed`; the ones the voice server did not take are kept in `unsent` for the next poll. */
const deliverExactAlertPushes = async (
  deliver: NonNullable<Parameters<typeof pollExactAlerts>[0]>["push"],
  pushed: readonly ExactAlertPush[],
  store: AlertStore
): Promise<void> => {
  if (deliver === undefined) {
    return;
  }
  const outcomes = await Promise.all(
    pushed.map((payload) => Promise.resolve(deliver(payload)))
  );
  store.unsent = pushed.flatMap((p, i) =>
    outcomes[i]?.delivered === false ? [p.alertId] : []
  );
};

const pollExactAlerts = async (
  opts: {
    now?: Date;
    people?: People;
    push?: (
      payload: ExactAlertPush
    ) =>
      | Promise<ExactAlertPushOutcome | undefined>
      | ExactAlertPushOutcome
      | undefined;
    sources?: readonly ListenedSource[];
    storePath?: string;
  } = {}
): Promise<{ matched: ExactAlertRecord[]; pushed: ExactAlertPush[] }> => {
  const now = opts.now ?? clock();
  const storePath = opts.storePath ?? DEFAULT_STORE;
  const rules = exactAlertsNow(now);
  if (rules.length === 0) {
    return { matched: [], pushed: [] };
  }
  const people = opts.people ?? (await readPeople());
  const compiled = rules.flatMap((rule) => {
    const isMatch = matcherOf(rule.effect.spec.filter, people);
    return isMatch ? [{ isMatch, rule }] : [];
  });
  if (compiled.length === 0) {
    return { matched: [], pushed: [] };
  }
  const store = readAlertStore(storePath);
  store.seen = Object.fromEntries(
    Object.entries(store.seen).filter(
      ([, when]) => now.getTime() - Date.parse(when) < SEEN_FOR
    )
  );
  const read = await readMatchedAlerts({
    compiled,
    cursor: store.cursor,
    earliestRuleAt: earliestRuleAtOf(rules, now.toISOString()),
    people,
    sources: opts.sources,
  });
  const { matched, pushed } = recordAlertMatches({
    allInstructions: instructionsNow(now),
    items: read.items,
    nowIso: now.toISOString(),
    people,
    store,
  });
  await deliverExactAlertPushes(
    opts.push,
    [...unsentPushesOf(store, now), ...pushed],
    store
  );
  writeJson(storePath, { ...store, cursor: read.cursor });
  if (matched.length > 0) {
    log("watch.exact_alerts", {
      matched: matched.length,
      pushed: pushed.length,
    });
  }
  return { matched, pushed };
};

/** Delivers one ID-only exact alert push to his phone through Life's voice-server push path (zero private content). */
const deliverExactAlertPush = async (
  payload: ExactAlertPush
): Promise<ExactAlertPushOutcome> => ({
  delivered: await notifyPhone({
    kind: "exactAlert.matched",
    level: "active",
    pushId: pushIdOf(payload.alertId),
  }),
});

export {
  deliverExactAlertPush,
  type ExactAlertPush,
  type ExactAlertRecord,
  exactAlertIdOf,
  pollExactAlerts,
  readExactAlertById,
  readExactAlerts,
};
