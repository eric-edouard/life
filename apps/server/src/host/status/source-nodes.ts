import type { Engine } from "../../core/engine";
import { SOURCES } from "../../memory/units/sources";
import { openRouterMemoryStatus } from "../../models/runtime-auth";
import type { Descriptor, Holding } from "../../sources/shared/contract";
import type { OverviewAction, OverviewNode } from "../../wire/overview";
import {
  archiveWhyOf,
  PHONE_SILENT_WHY,
} from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import type { assistantImportNow } from "../integrations/unfinished-imports";
import type { HostPlatform } from "../platform/host-platform-contract";
import { SPEECH_NEEDS_SETUP_WHY } from "../processes/voice";
import {
  countWordsOf,
  durationWordsOf,
  hourOf,
  listOf,
  monthWordsOf,
  overviewNodeOf,
} from "./overview-words";

// The left side of the overview: each source as he meets it on the map, from facts already read. Pure. A fact absent
// from `SourcesRead` could not be read, and is "Unknown" or left out, never 0.

type UnfinishedImportNow = NonNullable<ReturnType<typeof assistantImportNow>>;

/** What the map asks of the computer it runs on. */
export type OverviewHost = Pick<
  HostPlatform,
  "asksFullDiskAccess" | "computerWord" | "importsRecordings" | "keepsVoice"
> & {
  readHostComputer?: HostPlatform["readHostComputer"];
};

export interface SourcesRead {
  /** What came in today by source; `unreadable`: sources whose count failed. */
  today?: {
    bySource: ReadonlyMap<string, { count: number; latest: string }>;
    unreadable: readonly string[];
  };
  /** Networks whose last check says their connection is down, and the ones not checked yet. */
  bridges: {
    checking: readonly string[];
    down: readonly string[];
  };
  /** A null value means he deferred choosing a memory AI. */
  engine: { id: Engine; label: string } | null;
  /** The Google accounts signed in; absent when they could not be read. */
  google?: {
    accounts: readonly {
      address: string;
      isUnchecked?: true;
      valid: boolean;
    }[];
    /** Accounts Google granted less than Life asked for; null while that could not be checked. */
    short: readonly string[] | null;
  };
  hidden: readonly string[];
  /** The imports of an assistant's export that haven't ended, by source. */
  imports?: ReadonlyMap<string, UnfinishedImportNow>;
  /** What is saved by source; absent until it is counted. */
  holdings?: ReadonlyMap<string, Holding>;
  integrations?: readonly Integration[];
  host: OverviewHost;
  now: Date;
  screen?: { devices: number; ms: number };
  speech?: { conversations: number; ms: number };
  /** Whether Life's last read of the voice server worked: then one health check it missed is a busy computer. */
  isVoiceRead?: boolean;
  /** Whether a pendant is currently paired (`Paired` in the 3-state model). */
  isPendantPaired?: boolean;
  /** The sources whose count failed: whether Life holds anything of them is not known. */
  uncounted?: readonly string[];
  transcriber: "hybrid" | "local" | "mai";
}

interface MapSource {
  about: string;
  googleAccount: boolean;
  group: number;
  hasHistoryImport: boolean;
  icon: string;
  id: string;
  imported: boolean;
  kind: Descriptor["kind"];
  name: string;
  noun: string;
  setupBy?: Descriptor["setupBy"];
}

/** Every source on the map (`Descriptor.onMap`), in the order he sees them. */
export const MAP_SOURCES: readonly MapSource[] = SOURCES.flatMap((d) =>
  d.onMap === false
    ? []
    : [
        {
          googleAccount: d.googleAccount === true,
          hasHistoryImport: d.store?.historyImport !== undefined,
          icon: d.name,
          id: d.name,
          imported: d.imported === true,
          kind: d.kind,
          name: d.label,
          setupBy: d.setupBy,
          ...d.onMap,
        },
      ]
).toSorted((a, b) => a.group - b.group || a.order - b.order);

/** Its count means nothing to him: Screen Time's stints, Health's readings. */
const isUncounted = (s: MapSource) =>
  s.kind === "screen" || s.kind === "physical";

/** What no longer comes in, where "new" and its noun don't say it. */
const newWordsOf = (s: MapSource) =>
  s.kind === "mail"
    ? "new mail"
    : s.kind === "screen"
      ? "your screen time"
      : `new ${s.noun}s`;

type State = Pick<OverviewNode, "action" | "health" | "line" | "status">;
const button = (words: string, does: OverviewAction) => ({ does, words });
const page = (words: string, name: string) =>
  button(words, { kind: "page", page: name });

/** The supervisor's name of the part that reads each kind of source. */
export const PARTS = {
  archive: () => "archive",
  bridges: () => "chat-sync",
  speech: (host: OverviewHost) =>
    host.keepsVoice === "supervisor" ? "voice run server" : "voiceRefresh",
  watcher: () => "watch",
};
const tryAgain = (part: string) => button("Try again", { kind: "retry", part });

const isMissing = (i: Integration, kind: string) =>
  i.requirements.some(
    (r) =>
      r.kind === kind && !r.done && !(r.kind === "key" && r.optional === true)
  );

interface One {
  i: Integration;
  /** Whether Life already saved something of it; undefined until that is counted. */
  isHeld: boolean | undefined;
  r: SourcesRead;
  s: MapSource;
}

const unknownOf = (name: string): State => ({
  action: null,
  health: "unknown",
  line: "Not checked",
  status: `Life couldn’t check ${name} just now.`,
});

function offStateOf({ i, isHeld, r, s }: One): State {
  const was = {
    health: "off",
    line: isHeld === true ? "Off" : "Add",
    status:
      isHeld === true ? "Off. What it saved is still here." : "Not connected",
  } as const;
  if (s.imported) {
    return {
      ...was,
      action: button("Add a file", { kind: "import", source: s.id }),
    };
  }
  if (s.setupBy === "phone") {
    return {
      action: null,
      health: "off",
      line: isHeld === true ? "Off" : "On your phone",
      status: "Turn it on in Life on your phone.",
    };
  }
  if (
    s.googleAccount &&
    r.google?.accounts.some((a) => a.valid || a.isUnchecked === true) !== true
  ) {
    return { ...was, action: page("Connect", "sources") };
  }
  if (i.group === "messaging" && i.bridgeLinked !== true) {
    return {
      ...was,
      action: button("Connect", {
        account: null,
        kind: "sign_in",
        with: s.id,
      }),
    };
  }
  return {
    ...was,
    action: button("Turn on", { integration: i.id, kind: "turn_on" }),
  };
}

/** What stops arriving, for "New messages come in once…". */
const incomingOf = (s: MapSource) => `New ${s.noun}s`;

/** Google signed an account out, or gave less than Life needs: his other accounts still work. */
function googleStateOf({ isHeld, r }: One): State | undefined {
  if (r.google === undefined) {
    return unknownOf("Gmail");
  }
  const { accounts, short } = r.google;
  // One Life couldn't try (no network) is neither signed out nor known to work.
  const unchecked = accounts.filter((a) => a.isUnchecked === true).length;
  const signedOut = accounts
    .filter((a) => !a.valid && a.isUnchecked !== true)
    .map((a) => a.address);
  const bad = [...new Set([...signedOut, ...(short ?? [])])];
  if (bad.length === 0 && unchecked > 0) {
    return unknownOf("Gmail");
  }
  const good = accounts.length - bad.length - unchecked;
  const first = bad[0] ?? null;
  const action =
    first === null
      ? page("Connect", "sources")
      : button("Sign in again", {
          account: first,
          kind: "sign_in",
          with: "google",
        });
  if (good === 0) {
    // Nothing saved and no account: he never finished. Something saved: it worked, and stopped.
    return isHeld === true || first !== null
      ? {
          action,
          health: "broken",
          line: "Signed out",
          status:
            "Google signed Life out. New emails wait there until you sign in again.",
        }
      : { action, health: "off", line: "Add", status: "Not connected" };
  }
  if (bad.length > 0) {
    const why =
      signedOut.length > 0
        ? `Google signed Life out of ${listOf(signedOut)}.`
        : `Google didn’t give Life every permission for ${listOf(bad)}.`;
    return {
      action,
      health: "broken",
      line: `${good} of ${accounts.length} accounts`,
      status: `${why} Your other ${good === 1 ? "account still works" : "accounts still work"}.`,
    };
  }
  return short === null
    ? {
        ...unknownOf("Gmail"),
        status: "Life couldn’t check your Google permissions just now.",
      }
    : undefined;
}

function waitingStateOf(one: One): State {
  const { i, isHeld, r, s } = one;
  if (i.storeAbsent === true) {
    if (s.kind === "mail") {
      return {
        action: null,
        health: "off",
        line: "Open Mail once",
        status: "Open Mail once so Life can read it.",
      };
    }
    return {
      action: null,
      health: "off",
      line: s.kind === "photos" ? "No library" : "Not found",
      status:
        s.kind === "photos"
          ? "There is no Photos library on this Mac."
          : `There is no ${s.name} on this Mac.`,
    };
  }
  if (isMissing(i, "key")) {
    return {
      action: page("Finish setup", "messaging"),
      health: "off",
      line: "Finish setup",
      status: `${s.name} needs its keys before you can sign in.`,
    };
  }
  if (s.imported) {
    return offStateOf(one);
  }
  if (s.setupBy === "phone") {
    return {
      action: null,
      health: "off",
      line: "On your phone",
      status: "Turn it on in Life on your phone.",
    };
  }
  if (isHeld === undefined) {
    return unknownOf(s.name);
  }
  if (isMissing(i, "permission")) {
    const action = r.host.asksFullDiskAccess
      ? button("Open System Settings", {
          kind: "permission",
          permission: "full_disk_access",
        })
      : null;
    return isHeld
      ? {
          action,
          health: "broken",
          line: "No access",
          status: `Life needs Full Disk Access to read ${newWordsOf(s)}.`,
        }
      : {
          action,
          health: "off",
          line: "Finish setup",
          status: "Life needs Full Disk Access to read it.",
        };
  }
  if (isMissing(i, "sign_in")) {
    const does = { account: null, kind: "sign_in", with: s.id } as const;
    return isHeld
      ? {
          action: button("Sign in again", does),
          health: "broken",
          line: "Signed out",
          status: `${s.name} signed Life out. ${incomingOf(s)} come in once you sign in again.`,
        }
      : {
          action: button("Sign in", does),
          health: "off",
          line: "Finish setup",
          status: `Sign in to ${s.name} to finish.`,
        };
  }
  // On and allowed, its first copy not made yet.
  return {
    action: null,
    health: "connecting",
    line: "Connecting",
    status: "Connecting",
  };
}

function brokenStateOf({ i, r, s }: One): State {
  if (i.brokenRetry !== undefined) {
    return {
      action:
        i.brokenRetry === "voice" ? tryAgain(PARTS.speech(r.host)) : null,
      health: "broken",
      line: "Stopped",
      status:
        i.why !== undefined && i.why !== ""
          ? i.why
          : `Life can’t read ${s.name} right now. What it saved is safe.`,
    };
  }
  const isArchiveError =
    i.why === archiveWhyOf(i.name) || i.why === archiveWhyOf(s.name);
  if (r.bridges.checking.includes(s.id) && !isArchiveError) {
    return {
      action: null,
      health: "connecting",
      line: "Connecting",
      status: "Connecting",
    };
  }
  const isBridge = r.bridges.down.includes(s.id) && !isArchiveError;
  return {
    action: tryAgain(isBridge ? PARTS.bridges() : PARTS.archive()),
    health: "broken",
    line: "Stopped",
    status: isBridge
      ? `${s.name} stopped answering. Your saved ${s.noun}s are safe.`
      : `Life can’t read ${s.name} right now. What it saved is safe.`,
  };
}

/** The pendant: what records (`pendant`) and what turns it into text (`voice`), one node to him. */
function pendantStateOf(one: One, speech: Integration | undefined): State {
  const { i, r } = one;
  if (i.state === "off") {
    return {
      ...offStateOf(one),
      action: page("Connect a phone", "pair"),
    };
  }
  const isSpeechBroken = speech?.state === "broken";
  const needsSetup = Object.values(SPEECH_NEEDS_SETUP_WHY).find(
    (why) => why === speech?.why
  );
  if (isSpeechBroken && needsSetup !== undefined) {
    return {
      action: page("Finish setup", "langs"),
      health: "broken",
      line: "Finish setup",
      status: needsSetup,
    };
  }
  if (isSpeechBroken && r.isVoiceRead === true && i.state !== "broken") {
    return {
      action: null,
      health: "unknown",
      line: "Slow to answer",
      status: "Speech to text is slow to answer. Recordings wait safely.",
    };
  }
  if (isSpeechBroken && r.isVoiceRead !== true) {
    return {
      action: tryAgain(PARTS.speech(r.host)),
      health: "broken",
      line: "Stopped",
      status:
        "Speech to text stopped. Recordings wait safely until it starts again.",
    };
  }
  if (i.state === "broken") {
    return {
      action: null,
      health: "broken",
      ...(i.why === PHONE_SILENT_WHY
        ? {
            line: "No contact",
            status:
              "Your phone hasn’t reached this Mac for 12 hours. Open Life on your phone.",
          }
        : {
            line: "Can’t read",
            status:
              "Life can’t read your recordings right now. What it saved is safe.",
          }),
    };
  }
  return i.state === "working"
    ? workingStateOf(one)
    : {
        action: null,
        health: "connecting",
        line: "Waiting",
        status: "Waiting for speech from your phone.",
      };
}

/** Today's amount as he counts it; undefined when it could not be read. */
function amountOf(r: SourcesRead, s: MapSource): string | undefined {
  if (s.kind === "voice") {
    return r.speech && (r.speech.ms > 0 ? durationWordsOf(r.speech.ms) : "");
  }
  if (s.kind === "screen") {
    return r.screen && (r.screen.ms > 0 ? durationWordsOf(r.screen.ms) : "");
  }
  if (r.today === undefined || r.today.unreadable.includes(s.id)) {
    return undefined;
  }
  const count = r.today.bySource.get(s.id)?.count ?? 0;
  if (count === 0) {
    return "";
  }
  return s.kind === "physical" ? "Updated" : countWordsOf(count, s.noun);
}

function workingStateOf({ i, r, s }: One): State {
  if (s.imported) {
    // On an import, this line is only there while Life can't read the file's format yet.
    return i.backfill === undefined
      ? {
          action: button("Add newer file", { kind: "import", source: s.id }),
          health: "ok",
          line: "From a file",
          status: "Added from a file. New chats need a new file.",
        }
      : {
          action: null,
          health: "ok",
          line: "Paused",
          status:
            "Life can’t read this file yet. It goes on by itself after an update.",
        };
  }
  const action =
    s.kind === "voice" && r.host.importsRecordings
      ? button("Import recordings", { kind: "import_recordings" })
      : s.hasHistoryImport
        ? button("Import older chats", { kind: "older_chats" })
        : null;
  const amount = amountOf(r, s);
  return {
    action,
    health: "ok",
    line: amount === undefined ? "On" : amount || "Nothing today",
    status: "Working",
  };
}

/** An export being read, or stopped partway: said before anything else of its source, a first import having no other sign. */
function importStateOf(s: MapSource, now: UnfinishedImportNow): State {
  const progress = `${now.done} of ${now.total}`;
  return now.state === "running"
    ? {
        action: null,
        health: "connecting",
        line: progress,
        status: `Reading ${progress} conversations. New messages wait until it is done.`,
      }
    : {
        action: button("Continue", { kind: "continue_import", source: s.id }),
        health: "ok",
        line: "Paused",
        status: `Reading paused after ${progress} conversations. Nothing is lost.`,
      };
}

function stateOf(one: One, speech: Integration | undefined): State {
  const { i, r, s } = one;
  const unfinished = r.imports?.get(s.id);
  if (unfinished) {
    return importStateOf(s, unfinished);
  }
  const state = readStateOf(one, speech);
  // Hidden from memory, it is still read: what stops that is said, with its fix.
  return i.state !== "off" &&
    r.hidden.includes(s.id) &&
    (state.health === "ok" || state.action === null)
    ? {
        action: null,
        health: "ok",
        line: "Hidden",
        status: "Hidden from your memory. New ones are still saved.",
      }
    : state;
}

/** How a source's reading goes, whether or not he hid it from memory. */
function readStateOf(one: One, speech: Integration | undefined): State {
  const { i, s } = one;
  if (s.kind === "voice") {
    return pendantStateOf(one, speech);
  }
  if (i.state === "off") {
    return offStateOf(one);
  }
  const google = s.googleAccount ? googleStateOf(one) : undefined;
  if (google) {
    return google;
  }
  if (i.state === "waiting_on_user") {
    return waitingStateOf(one);
  }
  if (i.state === "broken") {
    return brokenStateOf(one);
  }
  if (i.state === "working") {
    return workingStateOf(one);
  }
  return s.imported
    ? offStateOf(one)
    : {
        action: null,
        health: "connecting",
        line: "Connecting",
        status: "Connecting",
      };
}

function todayFactsOf(r: SourcesRead, s: MapSource): OverviewNode["facts"] {
  const amount = amountOf(r, s);
  const value = amount === undefined ? "Unknown" : amount || "Nothing yet";
  const latest = r.today?.bySource.get(s.id)?.latest;
  const last =
    latest === undefined || isUncounted(s)
      ? []
      : [{ label: "Last received", value: hourOf(latest, r.now) }];
  if (s.kind === "voice") {
    return [
      { label: "Speech today", value },
      ...(r.speech === undefined
        ? []
        : [{ label: "Conversations", value: String(r.speech.conversations) }]),
      ...last,
    ];
  }
  return [
    { label: "Today", value },
    ...(s.kind === "screen" && r.screen && r.screen.devices > 0
      ? [{ label: "Devices", value: String(r.screen.devices) }]
      : []),
    ...last,
  ];
}

function savedFactsOf(r: SourcesRead, s: MapSource): OverviewNode["facts"] {
  const held = r.holdings?.get(s.id);
  if (held === undefined || held.count === 0) {
    return [];
  }
  return [
    ...(isUncounted(s)
      ? []
      : [{ label: "Saved", value: countWordsOf(held.count, s.noun) }]),
    ...(held.earliest === null
      ? []
      : [{ label: "History since", value: monthWordsOf(held.earliest) }]),
  ];
}

/** Where what Life reads goes to be understood, by the AI he chose. */
export const aiWordsOf = ({
  id,
  label,
}: NonNullable<SourcesRead["engine"]>) =>
  id === "openrouter"
    ? `${openRouterMemoryStatus()} (OpenRouter)`
    : `your AI, ${label}`;

const TRANSCRIBED = {
  hybrid:
    "Some languages are turned into text on this Mac. The others go to Microsoft Azure, through OpenRouter. Audio isn’t normally stored after processing.",
  local:
    "Turned into text on this Mac, unless you turn on cloud transcription.",
  mai: "Recordings go to Microsoft Azure, through OpenRouter, to be turned into text. Audio isn’t normally stored after processing.",
};

function privacyOf(r: SourcesRead, s: MapSource) {
  if (r.engine === null) {
    if (s.kind === "voice") {
      return `${TRANSCRIBED[r.transcriber]} The text isn’t sent to a memory AI until you choose one.`;
    }
    return s.kind === "photos"
      ? "Your photos never leave this Mac. No written description is sent to a memory AI until you choose one."
      : "It stays on this Mac. Life doesn’t send what it reads to a memory AI until you choose one.";
  }
  const ai = aiWordsOf(r.engine);
  if (s.kind === "voice") {
    return `${TRANSCRIBED[r.transcriber]} The text goes to ${ai}.`;
  }
  return s.kind === "photos"
    ? `Your photos never leave this Mac. Only a written description goes to ${ai}.`
    : `It stays on this Mac. To understand it, Life sends what it reads to ${ai}.`;
}

/** The integration a source is, by its id in the list. */
const integrationOf = (r: SourcesRead, id: string) =>
  r.integrations?.find(
    (i) => i.source === id && i.id !== "voice" && i.id !== "ai"
  );

/** What arrived today, as the dot on the map counts it: conversations for the pendant, never its turns. */
const arrivedOf = (r: SourcesRead, s: MapSource) =>
  s.kind === "voice"
    ? (r.speech?.conversations ?? 0)
    : (r.today?.bySource.get(s.id)?.count ?? 0);

/**
 * Every source as a node, in map order. `listed`: the sources this computer can have, so that one with no integration
 * read is "Not checked" while one this computer never has is absent.
 */
export function sourceNodesOf(
  r: SourcesRead,
  listed: ReadonlySet<string>
): OverviewNode[] {
  const speech = r.integrations?.find((i) => i.id === "voice");
  return MAP_SOURCES.flatMap((s) => {
    if (s.kind === "voice" && r.isPendantPaired === false) {
      return [];
    }
    const i = integrationOf(r, s.id);
    if (!i && (r.integrations !== undefined || !listed.has(s.id))) {
      return [];
    }
    const about =
      s.kind === "voice"
        ? "What your pendant records, turned into text."
        : s.about;
    const name = s.kind === "voice" ? "Pendant" : s.name;
    const { group, icon, id } = s;
    const base = { about, group, icon, id, name, privacy: privacyOf(r, s) };
    if (!i) {
      return [overviewNodeOf({ ...base, ...unknownOf(name) })];
    }
    const held =
      r.holdings === undefined || r.uncounted?.includes(id) === true
        ? undefined
        : (r.holdings.get(id)?.count ?? 0) > 0;
    const state = stateOf({ i, isHeld: held, r, s }, speech);
    const isReading =
      !s.imported &&
      !r.hidden.includes(id) &&
      (state.health === "ok" ||
        state.health === "broken" ||
        (s.kind === "voice" && state.health === "unknown"));
    return [
      overviewNodeOf({
        ...base,
        ...state,
        arrived: isReading ? arrivedOf(r, s) : 0,
        facts: [
          ...(isReading ? todayFactsOf(r, s) : []),
          ...savedFactsOf(r, s),
        ],
      }),
    ];
  });
}
