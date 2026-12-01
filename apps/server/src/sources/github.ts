import { settings } from "../core/settings";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  LATEST_VERSIONS,
  newestArchived,
  readArchived,
} from "./archived";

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
