import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOUR, MIN } from "../core/clock";
import { queuedEvents, readCursor } from "../host/desk-read";
import { pagesChannelOf, readWatched } from "../host/event-channels";
import type { EventFilter } from "../records/registered-agent";
import { register, setWait } from "./agent-actions";
import { readPeopleOnce, wakeDue } from "./desk-clock";
import { pollChannels } from "./event-queue";
import { advance, ahead, asgOf, on, setup } from "./test-desk";

// An agent's wait on the pages channel: code reads the page or file it watches every beat and wakes it only when the
// text changed since the last read, the first read being the baseline; no model.

const PAGE = "https://shop.example.com/tickets";
const OTHER = "https://news.example.com/";
const MEMO = "channel:pages";
const UNREAD = /pages could not be read since \S+: could not reach/;

afterEach(() => {
  setSystemTime();
});

/** A desk whose web holds `pages` (a watch missing from it fails to read), and an agent after its first turn waiting on `filters`. */
async function waitingOn(...filters: Partial<EventFilter>[]) {
  const s = setup();
  const pages: Record<string, string> = {};
  const channel = () =>
    pagesChannelOf((watch) =>
      watch in pages
        ? Promise.resolve(pages[watch] as string)
        : Promise.reject(new Error(`could not reach ${watch}`))
    );
  s.desk.channels = [channel()];
  const id = register(s.desk, {
    brief: "Test brief: buy tickets once they are on sale",
    folder: s.dir,
    runtime: "fake",
  });
  await wakeDue(s.desk);
  const rewait = (...events: Partial<EventFilter>[]) =>
    setWait(s.desk, on(s.desk, id), {
      events,
      reason: "the tickets page",
      until: ahead(24 * HOUR),
    });
  const set = await rewait(...filters);
  await s.end(id);
  const poll = async () => {
    advance(10 * MIN);
    await pollChannels(s.desk, readPeopleOnce());
  };
  const queued = () => queuedEvents(s.desk.db, asgOf(s.desk, id));
  /** A restart: a new channel and no last read in this process; only the desk's store remains. */
  const restart = () => {
    s.desk.channels = [channel()];
  };
  return { ...s, id, pages, poll, queued, restart, rewait, set };
}

test("the first read is the baseline; a change wakes once, a page read the same again never", async () => {
  const { pages, poll, queued, set } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  expect(set).not.toHaveProperty("error");
  pages[PAGE] = "200 Sold out";
  await poll();
  await poll();
  expect(queued()).toEqual([]);
  pages[PAGE] = "200 On sale now";
  await poll();
  await poll();
  const rows = queued();
  expect(rows.map((e) => e.name)).toEqual(["watch.changed"]);
  const facts = JSON.parse(rows[0]?.payload ?? "{}");
  expect(Object.keys(facts).sort()).toEqual([
    "at",
    "digest",
    "id",
    "source",
    "watch",
  ]);
  expect(facts.watch).toBe(PAGE);
  expect(rows[0]?.payload).not.toContain("On sale");
});

test("a page that changes back wakes again", async () => {
  const { pages, poll, queued } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  for (const text of ["A", "B", "A", "B"]) {
    pages[PAGE] = text;
    // biome-ignore lint/performance/noAwaitInLoops: each read follows the page's last change
    await poll();
  }
  expect(queued()).toHaveLength(3);
});

test("the last read survives a restart, so a change while Life was down still wakes", async () => {
  const { pages, poll, queued, restart } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  pages[PAGE] = "Sold out";
  await poll();
  restart();
  pages[PAGE] = "On sale";
  await poll();
  expect(queued().map((e) => e.name)).toEqual(["watch.changed"]);
});

test("`text_matches` tests the new text: a change that lacks the words wakes nothing", async () => {
  const { pages, poll, queued } = await waitingOn({
    channels: ["pages"],
    text_matches: "on sale",
    watch: PAGE,
  });
  pages[PAGE] = "Sold out";
  await poll();
  pages[PAGE] = "Sold out, more next week";
  await poll();
  expect(queued()).toEqual([]);
  pages[PAGE] = "On sale now";
  await poll();
  expect(queued()).toHaveLength(1);
});

test("a wait wakes only on its own watch, not another agent's", async () => {
  const { pages, poll, queued, rewait } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  await rewait(
    { channels: ["pages"], watch: PAGE },
    { channels: ["pages"], watch: OTHER }
  );
  pages[PAGE] = "same";
  pages[OTHER] = "old news";
  await poll();
  await rewait({ channels: ["pages"], watch: PAGE });
  pages[OTHER] = "new news";
  await poll();
  expect(queued()).toEqual([]);
});

test("a watch that fails keeps its last read and queues nothing; when every one fails the next wake says so", async () => {
  const { desk, fake, pages, poll, queued } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  pages[PAGE] = "Sold out";
  await poll();
  delete pages[PAGE];
  await poll();
  expect(queued()).toEqual([]);
  expect(Object.keys(JSON.parse(readCursor(desk.db, MEMO) ?? "{}"))).toEqual([
    PAGE,
  ]);
  advance(24 * HOUR);
  await wakeDue(desk);
  expect(fake.said.at(-1)?.message).toMatch(UNREAD);
  pages[PAGE] = "Sold out";
  await poll();
  expect(queued()).toEqual([]);
});

test("the last reads are dropped once no wait watches, so a later watch starts from a new baseline", async () => {
  const { desk, pages, poll, queued, rewait } = await waitingOn({
    channels: ["pages"],
    watch: PAGE,
  });
  pages[PAGE] = "Sold out";
  await poll();
  await rewait({ channels: ["whatsapp"] });
  await poll();
  expect(readCursor(desk.db, MEMO)).toBeNull();
  await rewait({ channels: ["pages"], watch: PAGE });
  pages[PAGE] = "On sale";
  await poll();
  expect(queued()).toEqual([]);
});

test("a wait refuses `pages` without `watch`, `watch` beside any other channel, and a watch that is no address or absolute path", async () => {
  const { rewait } = await waitingOn({ channels: ["pages"], watch: PAGE });
  const refusals = async (...filters: Partial<EventFilter>[]) =>
    (await Promise.all(filters.map((f) => rewait(f)))).map((r) =>
      "error" in r ? r.error : null
    );
  expect(
    await refusals(
      { channels: ["pages"] },
      { watch: PAGE },
      { channels: ["pages", "whatsapp"], watch: PAGE },
      { channels: ["pages"], watch: "tickets.html" },
      { channels: ["pages"], watch: "https://ana:secret@shop.example.com/" },
      { channels: ["pages"], watch: "/Users/test/notes.md" }
    )
  ).toEqual([
    "`pages` needs `watch`: the page or file",
    "`watch` needs `channels` naming only `pages`",
    "`watch` needs `channels` naming only `pages`",
    "`watch` is an http(s) address or a file's absolute path",
    "`watch` is an http(s) address or a file's absolute path",
    null,
  ]);
});

test("a watched file reads as `missing` until it is made, then by its size and words; a directory fails", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "pages-")), "status.txt");
  expect(await readWatched(path)).toBe("missing");
  writeFileSync(path, "ready");
  expect(await readWatched(path)).toBe("5 bytes\n\nready");
  expect(readWatched(dirname(path))).rejects.toThrow("is not a file");
});
