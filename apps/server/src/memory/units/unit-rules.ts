import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import { messageUnits } from "./build-units";
import { readKeptConversations } from "./read-units";
import { kindOf, sourceOf } from "./sources";
import type { Built, Message, Resolve } from "./units";
import {
  byDay,
  isAgentReport,
  isLifeMail,
  isNoReply,
  lifeChat,
  unitTitle,
} from "./units";

const SHORT_CHARS = 12;

const OTP_MAX = 200;

const OTP =
  /\b(otp|code|passcode|verification|vérification|รหัส)\b[^\n]*\d{4,8}|\d{4,8}[^\n]*\b(otp|code|รหัส)\b/i;

// A login-code mail says so in its subject; the code itself sits on a line of its own, below the first 200 characters.
const CODE_SUBJECT =
  /\b(?:verification|confirmation|security|login|sign-in|one-time) code\b|code de (?:vérification|confirmation|sécurité)|\bis your (?:\w+ )?code\b|\botp\b/i;

const CODE_MAIL_MAX = 1500;

/** A mail thread-day as the mail rules read it (a `Built` is one): its subject and its messages. */
interface Thread {
  messages: (Pick<Message, "bulk" | "fromMe" | "sender"> &
    Partial<Pick<Message, "transaction">>)[];
  unit: Pick<Unit, "source" | "title">;
}

/** Mail the owner never wrote in on that day, other than his agents' reports (the model judges those: he asked for their to-dos). */
const isMail = (t: Thread) =>
  kindOf(t.unit.source) === "mail" &&
  !t.messages.some((m) => m.fromMe || isAgentReport(m.sender));

const lifeMail = (t: Thread) =>
  kindOf(t.unit.source) === "mail" &&
  t.messages.every((m) => isLifeMail(m.sender, t.unit.title));

/** A login code: a short message that says so, or a mail whose subject says it is one (a long mail with a promo code in it is not). */
const isOneTimeCodeOf = (
  m: Pick<Message, "text">,
  unit: Pick<Unit, "source" | "title">
) =>
  (m.text.length <= OTP_MAX && OTP.test(m.text)) ||
  (kindOf(unit.source) === "mail" &&
    CODE_SUBJECT.test(unit.title) &&
    m.text.length <= CODE_MAIL_MAX);

/**
 * An automated message, by what it says itself, true for anyone: a no-reply sender, a list or bulk header, or a login
 * code; a transaction (an order, a booking, a bank notice) never is: its facts and appointments are read.
 */
const isAutomatedOf = (
  m: Pick<Message, "bulk" | "sender" | "text" | "transaction">,
  unit: Pick<Unit, "source" | "title">
) =>
  m.transaction !== true &&
  (isNoReply(m.sender) || Boolean(m.bulk) || isOneTimeCodeOf(m, unit));

/** A newsletter or marketing send (Mail saw a list id or an unsubscribe link) the owner never answered that day. */
const newsletter = (t: Thread) =>
  isMail(t) && t.messages.every((m) => m.bulk === true);

/** The mail thread-days (each its messages) `search` shows: by the rules' own terms, neither Life's own mail nor a newsletter. */
const searchableMail = (events: SourceEvent[]) =>
  byDay(events).filter((list) => {
    const [first] = list;
    if (!first) {
      return false;
    }
    const t = {
      messages: list,
      unit: { source: first.source, title: unitTitle(first) },
    };
    return !(lifeMail(t) || newsletter(t));
  });

/** Cheap code rules for obvious noise (§3.3), in order. The first rule that matches drops the unit. */
const RULES: [
  string,
  (b: Built, seen: Set<string>, kept: Set<string>) => boolean,
][] = [
  // Life's own chat (see lifeChat) and mail.
  ["life-output", (b) => b.unit.key === lifeChat() || lifeMail(b)],
  // An imported conversation the import step did not keep as about his life (memory/imported.jsonl).
  [
    "not-kept",
    (b, _seen, kept) =>
      sourceOf(b.unit.source).imported === true && !kept.has(b.unit.key),
  ],
  // The same content already seen. ponytail: a note-day whose change repeats one inside the window (a tick undone and
  // redone) keeps only the first; exempt notes from this rule if such repeats matter.
  ["duplicate", (b, seen) => seen.has(b.unit.hash)],
  [
    "too-short",
    (b) =>
      kindOf(b.unit.source) !== "voice" && b.unit.stats.chars < SHORT_CHARS,
  ],
  [
    "one-time-code",
    (b) =>
      b.messages.length > 0 &&
      b.messages.every((m) => isOneTimeCodeOf(m, b.unit)),
  ],
  ["newsletter", newsletter],
  // Automated mail (`isAutomatedOf`: no one answers it, no transaction in it) in a thread he never wrote in that day:
  // search still finds it. Whoever sent it is no test: a stranger's mail is read.
  [
    "automated",
    (b) =>
      isMail(b) &&
      b.messages.length > 0 &&
      b.messages.every((m) => isAutomatedOf(m, b.unit)),
  ],
];

/** Marks each unit a rule drops (`unit.drop` names the rule); `kept`: the imported conversations the import kept. */
function applyRules(built: Built[], kept = new Set<string>()) {
  const seen = new Set<string>();
  for (const b of built) {
    const rule = RULES.find(([, test]) => test(b, seen, kept))?.[0];
    // Mail rules need the original subject, including verification and Life report labels.
    const title = redact(b.unit.title);
    // Mixed threads are checked again by the arrival gate, one message at a time.
    b.unit.title =
      title !== b.unit.title &&
      kindOf(b.unit.source) === "mail" &&
      CODE_SUBJECT.test(b.unit.title)
        ? "Verification code"
        : title;
    seen.add(b.unit.hash);
    if (typeof rule === "string" && rule !== "") {
      b.unit.drop = rule;
    }
  }
  return built;
}

/**
 * The units of every source but the voice server, from their events with files shown (`showFiles`), the code rules applied: the
 * night's (`gather`) and the watcher's today (`publishTodayUnits`) alike. The voice server's are ruled apart; their hashes never
 * meet these, so the `duplicate` rule is the same either way.
 */
const sourceUnitsOf = (shown: SourceEvent[], resolve: Resolve) =>
  applyRules(messageUnits(shown, resolve), readKeptConversations());

export {
  applyRules,
  isAutomatedOf,
  isOneTimeCodeOf,
  searchableMail,
  sourceUnitsOf,
};
