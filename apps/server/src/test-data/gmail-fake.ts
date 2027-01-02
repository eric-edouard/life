import "./only-in-tests";
import type { GogRunner } from "../core/gog";

// A made-up Gmail for the copier's tests: messages as `gog gmail get` answers them, and a gog that answers searches by page.

type Answer = Record<string, unknown>;

export const T0 = new Date("2026-11-19T10:00:00.000Z").getTime();
export const HOUR_MS = 3600 * 1000;
export const ME = "me@example.com";
/** The live step's query (newer mail), as opposed to the backfill's. */
export const LIVE_SEARCH = /^(newer_than|after:)/;
export const ok = {
  code: 0,
  killed: null,
  stderr: "",
  stdout: "",
  timedOut: false,
};

const isAnswer = (value: unknown): value is Answer =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One `gog gmail get` answer for a made-up message: its headers, its own words, and the reply it quotes under them. */
export function got(id: string, over: Answer = {}) {
  const headers: Answer = {
    from: "Ana <Ana@Example.com>",
    message_id: `<${id}.mid@mail.example.com>`,
    subject: "The invoice",
    to: ME,
    ...(isAnswer(over.headers) ? over.headers : {}),
  };
  const internalDate =
    typeof over.internalDate === "string" ||
    typeof over.internalDate === "number"
      ? String(over.internalDate)
      : String(T0 - HOUR_MS);
  return {
    body:
      over.body ??
      "It went out today.\n\nOn Monday, Ana wrote:\n> is it coming?",
    headers,
    message: {
      id,
      internalDate,
      labelIds: over.labelIds,
      payload: {
        headers: Object.entries(headers).map(([name, value]) => ({
          name,
          value,
        })),
        parts: over.parts ?? [],
      },
      threadId: over.threadId ?? `th-${id}`,
    },
  };
}

/**
 * A made-up gog: `live` is each account's newer mail, `pages` its backfill pages by token (`""` the first), `messages`
 * each id's `get` answer, `dangling` the ids whose get fails. Every command line is kept.
 */
export function fakeGog() {
  const calls: string[][] = [];
  const live = new Map<string, string[]>();
  const junk = new Map<string, string[]>();
  /** A live search's pages by token, for a test whose gap takes more than one page. */
  const livePages = new Map<string, { ids: string[]; next?: string }>();
  const pages = new Map<string, { ids: string[]; next?: string }>();
  const messages = new Map<string, unknown>();
  const dangling = new Set<string>();
  const failing = new Set<string>();
  const run: GogRunner = (cmd) => {
    calls.push(cmd);
    const account = (cmd.find((a) => a.startsWith("--account=")) ?? "").slice(
      10
    );
    const args = cmd.slice(2, -3);
    if (failing.has(account)) {
      return Promise.resolve({ ...ok, code: 1, stderr: "invalid_grant" });
    }
    if (args[0] === "get") {
      const id = args[1] ?? "";
      return Promise.resolve(
        dangling.has(id)
          ? { ...ok, code: 1, stderr: "not found" }
          : { ...ok, stdout: JSON.stringify(messages.get(id) ?? {}) }
      );
    }
    const page = (args.find((a) => a.startsWith("--page=")) ?? "").slice(7);
    const query = args[2] ?? "";
    const asked = query.includes("(in:spam OR in:trash)")
      ? { ids: junk.get(account) ?? [], next: undefined }
      : LIVE_SEARCH.test(query)
        ? (livePages.get(`${account}|${page}`) ?? {
            ids: live.get(account) ?? [],
            next: undefined,
          })
        : (pages.get(`${account}|${page}`) ?? { ids: [], next: undefined });
    return Promise.resolve({
      ...ok,
      stdout: JSON.stringify({
        messages: asked.ids.map((id) => ({ id, threadId: `th-${id}` })),
        nextPageToken: asked.next,
      }),
    });
  };
  return {
    calls,
    dangling,
    failing,
    gets: () => calls.filter((c) => c[2] === "get"),
    junk,
    live,
    livePages,
    messages,
    pages,
    run,
    searches: () => calls.filter((c) => c[2] === "messages"),
  };
}
