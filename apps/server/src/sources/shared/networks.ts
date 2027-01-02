// Every network on a bridge, and how a bridge's notices say a call or content it could not hand over (`bun life bridge`, docs/use/bridges.md).

import type { UnavailableContent } from "../../wire/chat-message";

/** Directory and Contacts handles fed into a source's `reach` capability (`memory/people/reach.ts`). */
export interface ReachHandles {
  cardMails: string[];
  cardPhones: string[];
  email: string[];
  phone: string[];
  telegram?: string;
  whatsapp: string[];
}

/** A source as he meets it on the computer overview's map (`host/status/source-nodes.ts`). */
export interface MapEntry {
  about: string;
  /** The box it stands in: chats, mail and work, what his devices record, imports. */
  group: 0 | 1 | 2 | 3;
  /** Its mark's name; none: its source's name. */
  icon?: string;
  /** What the map calls it; none: its `label`. */
  name?: string;
  /** What one of it is ("message"), said with a count or "New …s". */
  noun: string;
  /** Its place in its group. */
  order: number;
}

/** What a bridge's notice says of a call: it started (its end comes later), it ended, or the whole call. */
export interface CallNotice {
  ends?: true;
  missed?: true;
  seconds?: number;
  video: boolean;
}

const META_CALL =
  /^(?:(?<missed>You missed)|.+ started) an? (?<kind>audio call|video chat)$|^(?<ended>Audio call|Video chat) ended$/;
// The length's form is the bridge's (`Voice call (5m33s)`, seen Nov 2026); the notice's time is taken as the call's.
const LINE_CALL =
  /^(?<missed>Missed )?(?<kind>[Vv]oice|[Vv]ideo) call(?: \((?:(?<h>\d+)h)?(?:(?<m>\d+)m)?(?<s>\d+)s\))?$/;

const VIDEO = /video/i;
// The pinned Telegram bridge's call action (`handletelegram.go`, MessageActionPhoneCall): "Call missed", "Video call
// ended (1 minute and 5 seconds)"; its length in go.mau.fi/util's `exfmt.Duration` words.
const TELEGRAM_CALL =
  /^(?<video>Video call|Call) (?<how>missed|rejected|disconnected|ended)(?: \((?<length>[^)]+)\))?$/;
const TELEGRAM_UNITS: Record<string, number> = {
  day: 86_400,
  hour: 3600,
  minute: 60,
  second: 1,
  week: 604_800,
};
const TELEGRAM_PART = /(\d+) (week|day|hour|minute|second)s?/g;
/** A Telegram username, `@` or not: what `t.me/<username>` opens. */
const TELEGRAM_USERNAME = /^@?[A-Za-z]\w{3,31}$/;

/** A call in the notices of Meta's bridge (Instagram, Messenger): its start, its end, or a missed one. */
function metaCallOf(text: string): CallNotice | undefined {
  const g = META_CALL.exec(text)?.groups;
  if (!g) {
    return undefined;
  }
  const video = VIDEO.test(g.kind ?? g.ended ?? "");
  if (g.ended !== undefined && g.ended !== "") {
    return { ends: true, video };
  }
  return g.missed !== undefined && g.missed !== ""
    ? { missed: true, seconds: 0, video }
    : { video };
}

const UNAVAILABLE_KINDS = new Map<string, UnavailableContent["kind"]>([
  ["audio", "voice"],
  ["file", "file"],
  ["image", "photo"],
  ["location", "location"],
  ["video", "video"],
  ["voice", "voice"],
]);
/** What a message of this type is: a bridge's `m.image`, an import's `IMAGE`, a notice's own word. */
export const sentKindOf = (type: string): UnavailableContent["kind"] =>
  UNAVAILABLE_KINDS.get(type.toLowerCase().replace(/^m\./, "")) ?? "message";
const META_ONCE = /^This (?<what>\w+) can only be (?:viewed|replayed) once\./;
const META_UNSUPPORTED = /^(?:Unsupported message|Unrecognized .+ attachment)/;
const META_FAILED =
  /^(?:Failed to transfer (?:attachment|media)|Too large attachment)/;
/** What Meta's bridge could not hand over, from the notice it writes in its place (`from-meta.go`, `from-instagram.go`). */
function metaUnavailableOf(text: string): UnavailableContent | undefined {
  const once = META_ONCE.exec(text)?.groups?.what;
  if (once !== undefined) {
    return { kind: sentKindOf(once), reason: "view-once" };
  }
  if (META_UNSUPPORTED.test(text)) {
    return { kind: "message", reason: "unsupported" };
  }
  return META_FAILED.test(text)
    ? { kind: "message", reason: "failed" }
    : undefined;
}

const LINE_UNAVAILABLE =
  /^\[(?<what>Image|Video|Audio|File|Location) unavailable(?<expired> — LINE media expired)?/;
/** What LINE's bridge could not hand over, from the notice it writes in its place (`connector/handlers`). */
function lineUnavailableOf(text: string): UnavailableContent | undefined {
  const g = LINE_UNAVAILABLE.exec(text)?.groups;
  return g?.what !== undefined
    ? {
        kind: sentKindOf(g.what),
        reason: g.expired === undefined ? "failed" : "expired",
      }
    : undefined;
}

const INSTAGRAM_NAME = /^[\w.]+$/;
/** Instagram's own pages, which are no one's profile. */
const INSTAGRAM_PAGES = new Set([
  "accounts",
  "ar",
  "direct",
  "explore",
  "s",
  "share",
]);
const INSTAGRAM_ITEMS = new Map([
  ["p", "post"],
  ["reel", "reel"],
  ["reels", "reel"],
  ["stories", "story"],
]);
/** What an Instagram link opens, read from the link alone: a post, a reel, a story, or a profile by its @name; none for another page. */
export function instagramTitleOf(link: string): string | undefined {
  const url = URL.parse(link);
  if (url?.hostname.replace(/^www\./, "") !== "instagram.com") {
    return undefined;
  }
  const [page = "", item, ...rest] = url.pathname.split("/").filter(Boolean);
  const what = INSTAGRAM_ITEMS.get(page);
  if (what !== undefined) {
    return item === undefined ? undefined : `Instagram ${what}`;
  }
  // A profile is `/<name>`, or `/_u/<name>` as the app shares it.
  const [name = "", ...more] = page === "_u" ? [item, ...rest] : [page, item];
  return more.every((x) => x === undefined) &&
    INSTAGRAM_NAME.test(name) &&
    !INSTAGRAM_PAGES.has(name)
    ? `Instagram profile @${name}`
    : undefined;
}

/** LINE reports the whole call in one notice. A bare call label supplies no duration. */
function lineCallOf(text: string): CallNotice | undefined {
  const g = LINE_CALL.exec(text)?.groups;
  if (
    !g ||
    ((g.missed === undefined || g.missed === "") && g.s === undefined)
  ) {
    return undefined;
  }
  if (g.missed !== undefined && g.missed !== "") {
    return { missed: true, seconds: 0, video: VIDEO.test(g.kind ?? "") };
  }
  const seconds = Number(g.h ?? 0) * 3600 + Number(g.m ?? 0) * 60 + Number(g.s);
  return { seconds, video: VIDEO.test(g.kind ?? "") };
}

/** A call in the Telegram bridge's notices: the whole call in one, missed or rejected (0 s), else its length (none said: 0 s). */
export function telegramCallOf(text: string): CallNotice | undefined {
  const g = TELEGRAM_CALL.exec(text)?.groups;
  if (!g) {
    return undefined;
  }
  const isUnanswered = g.how === "missed" || g.how === "rejected";
  const seconds = isUnanswered
    ? 0
    : [...(g.length ?? "").matchAll(TELEGRAM_PART)].reduce(
        (sum, [, n, unit]) =>
          sum + Number(n) * (TELEGRAM_UNITS[unit ?? ""] ?? 0),
        0
      );
  return {
    ...(isUnanswered ? { missed: true as const } : {}),
    seconds,
    video: g.video === "Video call",
  };
}

/** The one other person of a 1:1 chat: its one handle; none in a group. */
/** What a chat open link is made from: the chat's key, whether it is a group, its other members' handles and, on a bridge, its portal. */
export interface ChatOpenFacts {
  chat: string;
  handles: readonly string[];
  isGroup: boolean;
  /** The bridge's own ids for the chat (`portalOf`): its portal id, the other person's id and that ghost's identifiers. */
  portal?: { id: string; identifiers: readonly string[]; other: string | null };
}

const oneHandleOf = (c: ChatOpenFacts) =>
  c.isGroup || c.handles.length !== 1 ? undefined : c.handles[0];

/** A Telegram 1:1 with a username opens its thread; a numeric id or a group, none. */
const telegramOpenOf = (c: ChatOpenFacts) => {
  const h = oneHandleOf(c);
  return h !== undefined && h !== "" && TELEGRAM_USERNAME.test(h)
    ? `tg://resolve?domain=${h.replace("@", "")}`
    : undefined;
};

const DIGITS = /^\d+$/;
/** A Messenger 1:1 opens by the other person's id, as the bridge keeps it (its portal's other user, else the handle). */
const messengerOpenOf = (c: ChatOpenFacts) => {
  const id = c.isGroup ? undefined : (c.portal?.other ?? oneHandleOf(c));
  return id !== undefined && id !== "" && DIGITS.test(id)
    ? `fb-messenger://user-thread/${id}`
    : undefined;
};

/** An Instagram 1:1 opens by the other person's username (its ghost's `instagram:<username>`), else any thread by its id. */
const instagramOpenOf = (c: ChatOpenFacts) => {
  const username = c.isGroup
    ? undefined
    : c.portal?.identifiers
        .find((i) => i.startsWith("instagram:"))
        ?.slice("instagram:".length);
  if (username !== undefined && username !== "") {
    return `https://ig.me/m/${username}`;
  }
  return c.portal?.id !== undefined && c.portal.id !== ""
    ? `https://www.instagram.com/direct/t/${c.portal.id}/`
    : undefined;
};

/** A LinkedIn conversation's own id, the `2-…` part of its portal's `urn:li:msg_conversation` id. */
const LINKEDIN_THREAD = /^urn:li:msg_conversation:\(.*,(2-[^,)]+)\)$/;
const linkedinOpenOf = (c: ChatOpenFacts) => {
  const id = LINKEDIN_THREAD.exec(c.portal?.id ?? "")?.[1];
  return id !== undefined && id !== ""
    ? `https://www.linkedin.com/messaging/thread/${id}/`
    : undefined;
};

const CHATS = "Your chats, sent and received.";
const DIRECT = "Your direct messages, sent and received.";
/** What every network's place on the map has in common. */
const ON_MAP = { group: 0, noun: "message" } as const;

/**
 * When a line of WhatsApp's bridge log says the phone took the linking code: the bridge answers with `companion_finish`.
 * WhatsApp then links within seconds, or never says it won't.
 */
const whatsappCodeTakenAt = (line: string): number | undefined => {
  if (
    !(
      line.includes('"phone_code":true') &&
      line.includes(String.raw`stage=\"companion_finish\"`)
    )
  ) {
    return undefined;
  }
  const at = Date.parse(/"time":"([^"]+)"/u.exec(line)?.[1] ?? "");
  return Number.isNaN(at) ? undefined : at;
};

/**
 * Every network on a bridge (`bun life bridge`, docs/use/bridges.md), each a source of its own (`memory/units/sources.ts`):
 * what he calls it, the bridge's repository, its pinned git ref (`ref`, a release tag or full commit SHA it is built
 * from) and command to build, how its notices say a call (`callOf`), the config keys he must fill in himself (`appKeys`),
 * the bridge's login flow he signs in with on his Mac or the CLI (`loginFlow`, required: `networks.test.ts`, plus
 * optional `fallbackLoginFlow`), and its place on the computer overview's map (`onMap`). The one list.
 */
export const NETWORKS = [
  {
    appOpenUrl: "line://",
    callOf: lineCallOf,
    cmd: "cmd/matrix-line",
    integration: {
      privacy:
        "Signed in through Life's bridge on this computer: your LINE messages come straight to it, then what Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Ana sent the times for Saturday's train in the group.",
        ask: "What did Ana say about the trip?",
      },
    },
    label: "LINE",
    loginFlow: "dev.highest.matrix.line.email_login",
    name: "line",
    onMap: { about: CHATS, ...ON_MAP, order: 4 },
    ref: "1.2.0",
    unavailableOf: lineUnavailableOf,
    // His email and password, kept so Life signs LINE back in itself and he only confirms its PIN (his yes of 4 Dec 2026).
    remembersForm: "dev.highest.matrix.line.enter_creds",
    repo: "beeper/line",
  },
  {
    appOpenUrl: "instagram://direct-inbox",
    callOf: metaCallOf,
    chatOpenOf: instagramOpenOf,
    cmd: "cmd/mautrix-instagram",
    integration: {
      privacy:
        "Signed in through Life's bridge on this computer: your Instagram messages come straight to it, then what Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Sam's post: boxes packed, moving on Sunday.",
        ask: "What did Sam post about the move?",
      },
    },
    label: "Instagram",
    linkTitleOf: instagramTitleOf,
    loginFlow: "instagram",
    name: "instagram",
    onMap: { about: DIRECT, ...ON_MAP, order: 3 },
    // Past v0.2611.0 for #718 (Meta removed /v2/fb_icdc_fetch on 3 Dec 2026, breaking E2EE registration with 404).
    ref: "f0109881804b91633c9793bd4268372514650a30",
    repo: "mautrix/meta",
    unavailableOf: metaUnavailableOf,
  },
  {
    appOpenUrl: "fb-messenger://",
    // ponytail: Instagram's call notices assumed; a Messenger call in another wording stays a plain notice until seen.
    callOf: metaCallOf,
    chatOpenOf: messengerOpenOf,
    cmd: "cmd/mautrix-meta",
    integration: {
      privacy:
        "Signed in through Life's bridge on this computer: your Messenger messages come straight to it, then what Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Ana wrote in the group: dinner at 8, her place.",
        ask: "What did Ana plan for Friday?",
      },
    },
    label: "Messenger",
    loginFlow: "facebook",
    name: "messenger",
    onMap: { about: CHATS, ...ON_MAP, order: 5 },
    // Past v0.2611.0 for #718 (Meta removed /v2/fb_icdc_fetch on 3 Dec 2026, breaking E2EE registration with 404).
    ref: "f0109881804b91633c9793bd4268372514650a30",
    repo: "mautrix/meta",
    unavailableOf: metaUnavailableOf,
  },
  {
    // Its bridge exits until its config holds keys from my.telegram.org: Life's (`carriedAppKeys`), else his own (`bun life bridge link`).
    appKeys: {
      hint: "Log in there with your phone number, open API development tools and create an app. Then copy its api_id and api_hash here.",
      opens: "https://my.telegram.org",
      paths: ["network.api_id", "network.api_hash"],
      secret: ["network.api_hash"],
    },
    appOpenUrl: "tg://",
    callOf: telegramCallOf,
    // A username opens its chat; a numeric id opens nothing.
    chatLinkOf: (handle: string) =>
      TELEGRAM_USERNAME.test(handle)
        ? `https://t.me/${handle.replace("@", "")}`
        : undefined,
    chatOpenOf: telegramOpenOf,
    cmd: "cmd/mautrix-telegram",
    fallbackLoginFlow: "phone",
    integration: {
      privacy:
        "Signed in through Life's bridge on this computer: your Telegram messages come straight to it, then what Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Sam's message: the link to the new docs, on Tuesday.",
        ask: "What did Sam send in the channel?",
      },
    },
    label: "Telegram",
    loginFlow: "qr",
    name: "telegram",
    onMap: { about: CHATS, ...ON_MAP, order: 7 },
    reach: {
      handles: (d: ReachHandles) =>
        d.telegram !== undefined && d.telegram !== "" ? [d.telegram] : [],
      order: 3,
    },
    ref: "v0.2611.0",
    repo: "mautrix/telegram",
  },
  {
    appOpenUrl: "linkedin://messaging",
    chatOpenOf: linkedinOpenOf,
    cmd: "cmd/mautrix-linkedin",
    integration: {
      privacy:
        "Signed in through Life's bridge on this computer: your LinkedIn messages come straight to it, then what Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Two people replied; Ana asked about the role you posted.",
        ask: "Who replied to my post?",
      },
    },
    label: "LinkedIn",
    loginFlow: "cookies",
    name: "linkedin",
    onMap: { about: DIRECT, ...ON_MAP, order: 6 },
    ref: "v0.2611.0",
    repo: "mautrix/linkedin",
  },
  {
    appOpenUrl: "whatsapp://",
    cmd: "cmd/mautrix-whatsapp",
    fallbackLoginFlow: "phone",
    hasOwnArchive: true,
    integration: {
      privacy:
        "Link WhatsApp once to read chats and send messages you approve. What Life reads goes to the AI you chose.",
      requirements: [],
      value: {
        answer: "Sam's message from Tuesday: dinner at 8, his place.",
        ask: "What did Sam say about Saturday?",
      },
    },
    label: "WhatsApp",
    loginFlow: "qr",
    name: "whatsapp",
    onMap: { about: CHATS, ...ON_MAP, order: 1 },
    linkingCode: {
      stepId: "fi.mau.whatsapp.login.code",
      takenAtOf: whatsappCodeTakenAt,
    },
    ref: "v0.2612.0",
    repo: "mautrix/whatsapp",
  },
] as const satisfies readonly (Record<string, unknown> & NetworkFacts)[];

/** The network named `name`: one of NETWORKS, by its typed name. */
export const networkNamed = (name: Network["name"]): Network => {
  const found = NETWORKS.find((n) => n.name === name);
  if (found === undefined) {
    throw new Error(`unknown network: ${name}`);
  }
  return found;
};

// The literal entries keep their names typed; a network with no calls has no `callOf`.
export type Network = (typeof NETWORKS)[number] & NetworkFacts;
interface NetworkFacts {
  appKeys?: {
    hint: string;
    /** The page where the keys are made. */
    opens: string;
    paths: readonly string[];
    secret: readonly string[];
  };
  callOf?: (text: string) => CallNotice | undefined;
  chatLinkOf?: (handle: string) => string | undefined;
  /** The exact thread in its app on his phone (`Descriptor.chatOpenOf`); none: its `appOpenUrl`. */
  chatOpenOf?: (c: ChatOpenFacts) => string | undefined;
  fallbackLoginFlow?: string;
  loginFlow: string;
  onMap: MapEntry;
  /** Its step that shows a code to type in its app, and when a line of its bridge's log says the app took that code. */
  linkingCode?: {
    stepId: string;
    takenAtOf: (logLine: string) => number | undefined;
  };
  /** What a link of its own opens, from the link alone. */
  linkTitleOf?: (url: string) => string | undefined;
  /** Bridge writes a dedicated non-Matrix archive: stays quiet while its source is off, treats a linked empty archive as connected, and masks raw archive errors. */
  hasOwnArchive?: true;
  reach?: { handles: (d: ReachHandles) => string[]; order: number };
  /** The login step whose answers Life keeps (`sources/matrix/matrix-remembered-sign-in.ts`), to sign the network back in itself. */
  remembersForm?: string;
  /** What a notice of its bridge stands for, when it stands for content only its own app can show. */
  unavailableOf?: (text: string) => UnavailableContent | undefined;
}
