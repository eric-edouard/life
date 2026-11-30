import { HOUR, iso, MIN } from "../core/clock";
import { log } from "../core/log";
import { cliEnv } from "../core/platform";
import { exec } from "../core/proc";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  LATEST_VERSIONS,
  newestArchived,
  readArchived,
} from "./archived";

// The GitHub source, as stored: the issues and issue comments Life copied into `archive/github.sqlite` (one chat per
// issue, `owner/name#12`, each version kept, like a bridge's), read from there and never asked of GitHub again (his word
// of 30 Nov 2026: GitHub leaves Life, its stored data stays readable). Beside it, the GitHub activity of the repos the
// agents' waits name (`githubActivityReader`): read for a wake only, never stored, and the only `gh` Life runs.

type Run = Awaited<ReturnType<typeof exec>>;

const GH_MS = 15_000;

/** `gh` with the environment a CLI Life starts gets (none of Life's secrets): it holds its own login. */
const gh = (
  run: typeof exec,
  args: string[],
  stdin?: string,
  timeout = GH_MS
) =>
  run(["gh", ...args], {
    env: { ...cliEnv(), GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    stdin,
    timeout,
  });

/** `gh`'s output, or a throw saying why it failed. */
async function ghOut(run: typeof exec, args: string[], timeout = GH_MS) {
  const r = await gh(run, args, undefined, timeout);
  if (r.killed || r.code !== 0) {
    throw new Error(
      `gh ${r.killed ? "didn't answer" : `failed: ${r.stderr.trim().slice(-200)}`}`
    );
  }
  return r.stdout;
}

/** A message's chat name in SQL (`t` its table's alias): its issue's latest title. */
const titleOf = (t: string) =>
  `(select x.chatName from messages x where x.chat = ${t}.chat and x.eventId = 'issue' order by x.rowid desc limit 1)`;

/** The issues and comments the archive kept since `since`, as events; a chat's name is its issue's latest title. */
export function readGithub(
  since: Date,
  archive = ARCHIVE,
  before?: Date
): SourceEvent[] {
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
  );
}

/** Its newest message, for its card. */
export const newestGithub = () =>
  newestArchived("github", "select at from messages order by at desc limit 1");

/** A GitHub activity a wait names, as `githubActivityReader` reads it: its facts, and `words` (its title and body), only tested by a wait's `text_matches`. */
export interface GithubActivity {
  at: string;
  id: string;
  kind: string;
  link: string | null;
  number: number | null;
  repo: string;
  who: string;
  words: string;
}

/**
 * The repo events kept, by GitHub's type, as the kind a wake names; an issue's or pull request's with what was done
 * (`issue.closed`, `issue.labeled`, `pr.merged`: every action GitHub gives); every other type (a push, a star) is dropped.
 */
const ACTIVITY_KINDS: Record<string, string> = {
  IssueCommentEvent: "comment",
  IssuesEvent: "issue.",
  PullRequestEvent: "pr.",
  PullRequestReviewCommentEvent: "review_comment",
  PullRequestReviewEvent: "review",
};
/** The fewest seconds between two reads of one repo's events; GitHub's `X-Poll-Interval` may ask more. */
const ACTIVITY_EVERY_S = 60;
/** How long an owner's repos (`owner/*`) stand before they are listed again. */
const OWNER_REPOS_FOR = HOUR;
/**
 * The most repos one read asks about: 25 a minute is at most 1,500 counted requests an hour, beside the copier's 360 a
 * listed repo, under GitHub's 5,000. A 304 (nothing new since the ETag sent as `If-None-Match`) does not count against
 * that limit for an authenticated request (GitHub's REST API best practices; its events API: "your rate limit is not
 * used"), so a quiet repo costs nothing.
 */
export const ACTIVITY_REPOS_MAX = 25;

interface Said {
  body?: string | null;
  html_url?: string;
  number?: number;
  title?: string;
}
interface RepoEvent {
  actor: { login: string } | null;
  created_at: string;
  id: string;
  payload: {
    action?: string;
    comment?: Said;
    issue?: Said;
    number?: number;
    pull_request?: Said;
    review?: Said;
  };
  repo: { name: string };
  type: string;
}

/** A repo event as an activity, none for a type left out. */
function activityOf(e: RepoEvent): GithubActivity[] {
  const base = ACTIVITY_KINDS[e.type];
  if (!base) {
    return [];
  }
  const kind = base.endsWith(".") ? base + (e.payload.action ?? "?") : base;
  const { comment, issue, pull_request: pr, review } = e.payload;
  const item = issue ?? pr;
  const said = comment ?? review ?? item;
  const number = item?.number ?? e.payload.number ?? null;
  return [
    {
      at: iso(Date.parse(e.created_at)),
      id: e.id,
      kind,
      // A pull request's own event comes with its number only (GitHub's trimmed payloads).
      link:
        said?.html_url ??
        (number
          ? `https://github.com/${e.repo.name}/${base === "issue." ? "issues" : "pull"}/${number}`
          : null),
      number,
      repo: e.repo.name,
      who: e.actor?.login ?? "ghost",
      words: [item?.title, said?.body].filter(Boolean).join("\n"),
    },
  ];
}

const BLANK_LINE = /\r?\n\r?\n/;
const LINE = /\r?\n/;
const STATUS = /^HTTP\/[\d.]+ (\d{3})/;
/** `gh api -i`'s answer: its status, its headers (lower case) and its body. `gh` exits 1 on a 304, so the status decides. */
function parseHttp(r: Run) {
  const [head = "", ...rest] = r.stdout.split(BLANK_LINE);
  const [statusLine = "", ...lines] = head.split(LINE);
  const status = Number(STATUS.exec(statusLine)?.[1] ?? 0);
  const headers = new Map(
    lines.map((l) => {
      const at = l.indexOf(":");
      return [l.slice(0, at).trim().toLowerCase(), l.slice(at + 1).trim()];
    })
  );
  return { body: rest.join("\n\n"), headers, status };
}

/** How long one read may take in all: the desk's tick waits for it, and other agents with it. */
const ACTIVITY_READ_MS = 45_000;

/**
 * The reader of the repos the open waits name (`owner/name`, or an owner's repos, `owner/*`: the first 100 `gh repo
 * list` gives, listed once an hour): each repo's newest 100 events, asked with the last good answer's ETag and no sooner
 * than GitHub's poll interval after its last answer, so a repo with nothing new gives none and costs nothing; at most
 * `ACTIVITY_REPOS_MAX` repos and `ACTIVITY_READ_MS` a read, the longest unasked first (a failed ask counts as asked, so
 * it waits its turn), the rest on the next reads. Its ETags and owners' lists live in this process only. A repo or owner
 * that fails is logged and asked again later; a read where every ask failed throws.
 * ponytail: GitHub says its events can lag 30 s to 6 h; per-kind feeds (issues, comments, each pull request's reviews)
 * if a wait ever needs them sooner. More than 100 events in a repo between two reads drop the oldest.
 */
export function githubActivityReader({
  readMs = ACTIVITY_READ_MS,
  run = exec,
}: {
  readMs?: number;
  run?: typeof exec;
} = {}) {
  const owners = new Map<
    string,
    { at: number; repos: string[]; tried: number }
  >();
  const asked = new Map<string, { etag?: string; next: number }>();
  /** When each ask of a repo's events in the last minute was made, oldest first. */
  const asks: number[] = [];
  const listOwner = async (owner: string, timeout: number) =>
    (
      await ghOut(
        run,
        [
          "repo",
          "list",
          owner,
          "--no-archived",
          "--limit",
          "100",
          "--json",
          "nameWithOwner",
          "--jq",
          ".[].nameWithOwner",
        ],
        timeout
      )
    )
      .split("\n")
      .filter(Boolean)
      .map((r) => r.toLowerCase());
  const askRepo = async (repo: string, timeout: number) => {
    const etag = asked.get(repo)?.etag;
    const r = await gh(
      run,
      [
        "api",
        "-i",
        ...(etag ? ["-H", `If-None-Match: ${etag}`] : []),
        `repos/${repo}/events?per_page=100`,
      ],
      undefined,
      timeout
    );
    const answer = parseHttp(r);
    const isAnswer =
      !r.killed &&
      ((answer.status === 200 && r.code === 0) || answer.status === 304);
    if (!isAnswer) {
      throw new Error(
        `${repo}: ${answer.status && !r.killed ? `HTTP ${answer.status}` : "gh didn't answer"}`
      );
    }
    // Decoded before its ETag is kept: a cut answer is asked again with the last good one.
    const events =
      answer.status === 304
        ? []
        : (JSON.parse(answer.body) as RepoEvent[]).flatMap(activityOf);
    const every = Math.max(
      ACTIVITY_EVERY_S,
      Number(answer.headers.get("x-poll-interval")) || 0
    );
    return { etag: answer.headers.get("etag") ?? etag, events, every };
  };
  /** Whether an owner's list is due: never listed, an hour old, or a failed list a minute on. */
  const isListDue = (owner: string, now: number) => {
    const known = owners.get(owner);
    return !known || now - known.at >= OWNER_REPOS_FOR;
  };
  /**
   * An owner's repos listed again, its last list kept on a failure (asked again a minute on). Only an ask of a repo's
   * events counts as GitHub answering (`answered`): a list alone says nothing of the repos.
   */
  const listInTurn = async (owner: string, p: ReadPass) => {
    p.calls += 1;
    try {
      const listed = await listOwner(owner, timeoutOf(p));
      owners.set(owner, { at: p.at(), repos: listed, tried: p.at() });
    } catch (e) {
      p.failure(`${owner}/*: ${(e as Error).message}`);
      owners.set(owner, {
        at: p.at() - OWNER_REPOS_FOR + ACTIVITY_EVERY_S * 1000,
        repos: owners.get(owner)?.repos ?? [],
        tried: p.at(),
      });
    }
  };
  /** A repo's new activity; a failed ask keeps its last good ETag and waits its turn like an answered one. */
  const askInTurn = async (repo: string, p: ReadPass) => {
    p.calls += 1;
    const etag = asked.get(repo)?.etag;
    try {
      const a = await askRepo(repo, timeoutOf(p));
      asked.set(repo, { etag: a.etag, next: p.at() + a.every * 1000 });
      p.answered += 1;
      return a.events;
    } catch (e) {
      asked.set(repo, { etag, next: p.at() + ACTIVITY_EVERY_S * 1000 });
      p.failure((e as Error).message);
      return [];
    }
  };
  /** The due ones of `repos`, the longest unasked first, asked while the read has time and the last minute's asks are under the cap. */
  const askDue = async (repos: string[], now: number, p: ReadPass) => {
    const nextOf = (repo: string) => asked.get(repo)?.next ?? 0;
    const read: GithubActivity[] = [];
    for (const repo of repos
      .filter((r) => nextOf(r) <= now)
      .toSorted((a, b) => nextOf(a) - nextOf(b))) {
      const minuteAgo = p.at() - MIN;
      while ((asks[0] ?? minuteAgo) < minuteAgo) {
        asks.shift();
      }
      if (p.left() <= 0 || asks.length >= ACTIVITY_REPOS_MAX) {
        break;
      }
      asks.push(p.at());
      // biome-ignore lint/performance/noAwaitInLoops: one gh at a time, within the read's time
      read.push(...(await askInTurn(repo, p)));
    }
    return read;
  };
  /** The last read's failure while no ask has answered since: a read that asks nothing keeps saying it. */
  let outage: Error | undefined;
  return async (named: string[], now: number) => {
    const p = readPassOf(now, readMs);
    const wanted = [...new Set(named.map((n) => n.toLowerCase()))];
    const ownersNamed = wanted
      .filter((n) => n.endsWith("/*"))
      .map((n) => n.slice(0, -2));
    // At most one owner listed a read, the one tried longest ago: a slow or failing owner holds up no repo for more
    // than one `gh` call.
    const [toList] = ownersNamed
      .filter((o) => isListDue(o, now))
      .toSorted(
        (a, b) => (owners.get(a)?.tried ?? 0) - (owners.get(b)?.tried ?? 0)
      );
    if (toList) {
      await listInTurn(toList, p);
    }
    // One rotation over every repo named outright or listed under a named owner: the longest unasked first.
    const repos = new Set([
      ...wanted.filter((n) => !n.endsWith("/*")),
      ...ownersNamed.flatMap((o) => owners.get(o)?.repos ?? []),
    ]);
    const read = await askDue([...repos], now, p);
    // An answer, or a read whose every call went through (an owner listed with no repos), ends an outage.
    if (p.answered > 0 || (p.calls > 0 && p.failed.length === 0)) {
      outage = undefined;
    } else if (p.failed.length > 0) {
      outage = new Error(p.failed.join("; "));
    }
    if (outage && p.answered === 0) {
      throw outage;
    }
    return read;
  };
}

/** One read's time and outcomes: what is left of its time, the instant now by the time spent, its failures (logged) and answers. */
interface ReadPass {
  answered: number;
  at: () => number;
  /** How many `gh` calls it made, answered or not. */
  calls: number;
  failed: string[];
  failure: (error: string) => void;
  left: () => number;
}

/** A `gh` call's timeout within what is left of the read, whole milliseconds. */
const timeoutOf = (p: ReadPass) =>
  Math.max(1, Math.floor(Math.min(GH_MS, p.left())));

const readPassOf = (now: number, readMs: number): ReadPass => {
  const started = performance.now();
  const failed: string[] = [];
  return {
    answered: 0,
    at: () => now + (performance.now() - started),
    calls: 0,
    failed,
    failure: (error) => {
      failed.push(error);
      log("source.read", {
        error,
        ok: false,
        source: "github",
        what: "activity",
      });
    },
    left: () => readMs - (performance.now() - started),
  };
};
