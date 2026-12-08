import { HOUR } from "../core/clock";
import { settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  LATEST_VERSIONS,
  newestArchived,
  readArchived,
  readArchivedMessageAt,
} from "./archived";
import type { Descriptor } from "./contract";

// The GitHub source, as stored: the issues and issue comments Life copied into `archive/github.sqlite` (one chat per
// issue, `owner/name#12`, each version kept, like a bridge's), read from there and never asked of GitHub again (his word
// of 30 Nov 2026: GitHub leaves Life, its stored data stays readable).

const ISSUE = /^([\w.-]+\/[\w.-]+)#\d+$/;

/** A message's chat name in SQL (`t` its table's alias): its issue's latest title. */
const titleOf = (t: string) =>
  `(select x.chatName from messages x where x.chat = ${t}.chat and x.eventId = 'issue' order by x.rowid desc limit 1)`;

/** The issues and comments the archive kept since `since`, as events; a chat's name is its issue's latest title. */
export function readGithub(
  since: Date,
  archive = ARCHIVE,
  before?: Date,
  repos = settings().githubRepos ?? []
): SourceEvent[] {
  const listed = new Set(repos);
  return readArchived(
    "github",
    `select l.id, l.chat, ${titleOf("l")} as chatName,
      l.sender, l.fromMe, l.at, l.type, l.text, l.deleted
      from (${LATEST_VERSIONS}) l`,
    since,
    archive,
    (raw) => raw,
    () => ({ files: [] }),
    before
  ).filter((e) => listed.has(ISSUE.exec(e.chat)?.[1] ?? ""));
}

/** Its newest message, for its card. */
export const newestGithub = () =>
  newestArchived("github", "select at from messages order by at desc limit 1");

export const githubSource: Descriptor = {
  chatDays: 30,
  // Every issue is a thread of many: never a 1:1 chat.
  group: () => true,
  integration: {
    privacy:
      "Read from the archive of your GitHub issues; what Life read went to the AI you chose.",
    requirements: [],
    value: {
      answer: "Three pull requests on two repos, the last one on Friday.",
      ask: "What did I merge this week?",
    },
  },
  isWorkTracker: true,
  kind: "chat",
  label: "GitHub",
  messageAt: (id) => readArchivedMessageAt("github", id),
  name: "github",
  newest: newestGithub,
  read: (since, before) => readGithub(since, undefined, before),
  retired: true,
  silentAfter: Number.POSITIVE_INFINITY,
  // Copied no more (github.ts): the archive keeps what it holds, and its exports carry it.
  store: { copies: "messages" },
};

// Git and GitHub left Life (his word of 30 Nov 2026) and are not read again: their stored units stay, read from what
// each kept (`units.ts` `builtFor`).
export const gitSource: Descriptor = {
  integration: {
    privacy:
      "Read on this computer from the repos in your folder; what Life read of their commits went to the AI you chose.",
    requirements: [],
    value: {
      answer: "Fourteen commits across three repos, most of them on Wednesday.",
      ask: "How much did I commit this week?",
    },
  },
  kind: "repo",
  label: "Git",
  name: "git",
  retired: true,
  silentAfter: 72 * HOUR,
};
