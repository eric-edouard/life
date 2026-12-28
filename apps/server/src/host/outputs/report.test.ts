import { expect, mock, spyOn, test } from "bun:test";

import { clock, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { AGENT_WORD } from "../../core/life-names";
import { WINDOWS } from "../../core/platform";
import * as proc from "../../core/proc";
import { setSettings, settings } from "../../core/settings";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { readState, recordState, scheduleAt } from "../../memory/runs/schedule";
import { entryLine, LedgerEntry } from "../../records/ledger-entry";
import { isNightlySubject } from "../../sources/mail/mail-nightly-report";
import type { mailNightlyReport } from "../../sources/mail/mail-nightly-report-send";
import { action, madeBy } from "../../test-data/record-fixtures";
import { WATCHER_HEALTH } from "../health/watcher-health";
import { notifyArgs } from "../platform/notify";
import type { Night } from "./report";
import {
  actFailedReport,
  deliverNightlyReport,
  failureReport,
  alertKeyOf,
  markTold,
  pastCards,
  untoldCards,
  pastReport,
  redCards,
  sendReport,
  successReport,
} from "./report";

const MORE = /\+\d+ more/;

test("an action reads as what it did, his words, and how it ended", () => {
  expect(entryLine(action({}))).toBe(
    "“Buy checked baggage” in Travel ← “write that down in the to-dos”"
  );
  expect(
    entryLine(
      action({ after: { title: "Y" }, before: { title: "X" }, kind: "edit" })
    )
  ).toContain("“X” → “Y” ←");
  expect(
    entryLine(
      action({
        after: { due: "2026-10-16" },
        before: { title: "X" },
        kind: "edit",
      })
    )
  ).toContain("“X”: due 2026-10-16");
  expect(entryLine(action({ error: "boom", result: "failed" }))).toEndWith(
    " FAILED: boom"
  );
  expect(entryLine(action({ error: "partial: section: x" }))).toEndWith(
    " (partial: section: x)"
  );
  expect(entryLine(action({ result: "duplicate" }))).toEndWith(
    " duplicate of #12"
  );
});

test("an old ledger line still parses and reads: an email to Instinct (until 19 Oct)", () => {
  const old = LedgerEntry.parse({
    ...action({}),
    after: { subject: "Book a table" },
    kind: "instinct",
    target: "mailto:x@y.z",
  });
  expect(entryLine(old)).toStartWith("to Instinct: “Book a table” ←");
});

test("an old ledger line still parses and reads: a request heard in his speech, with its timing (until 19 Oct)", () => {
  const old = LedgerEntry.parse({
    ...action({}),
    timing: {
      actMs: 1200,
      arrived: "2026-10-15T10:06:24.000Z",
      heard: "2026-10-15T10:07:54.000Z",
      modelMs: 12_400,
    },
    via: { ...madeBy, prompt: "intent.v6" },
  });
  expect(entryLine(old)).toBe(
    "“Buy checked baggage” in Travel ← “write that down in the to-dos”"
  );
});

test("an ask reads as his words to Orbit, a low-confidence one says so", () => {
  const ask = (confidence: string) =>
    LedgerEntry.parse({
      ...action({}),
      after: { agent: "Orbit", confidence, conversation: "c1", turns: [4, 5] },
      kind: "ask",
      target: AGENT_WORD,
      via: "watch",
    });
  expect(entryLine(ask("high"))).toBe(
    "to Orbit ← “write that down in the to-dos”"
  );
  expect(entryLine(ask("low"))).toStartWith("to Orbit (low confidence) ←");
});

const night = (facts: number) =>
  ({
    acted: { actions: [], problems: [] },
    agents: [],
    archive: "Archive: no failure",
    backup: "Last backup: 2026-10-15 05:00, 5.5 GB",
    birthdays: [],
    requestsForOwner: [],
    done: [],
    episodes: {
      agreement: { agreement: 0.75, labeled: 40 },
      episodes: 6,
      model: "codex/m/high",
      people: [{ name: "Pim", relation: "the plumber" }],
      read: 2,
      units: 9,
    },
    extracted: { added: 2, model: "codex/m/high", read: 3, retired: 1 },
    files: {
      copied: 1,
      described: 4,
      failed: 1,
      missing: ["pdftotext"],
      read: 2,
    },
    from: "2026-10-12",
    keyObservations: Array.from({ length: facts }, (_, i) => ({
      id: `obs_${i}`,
      page: "Shop",
      text: `fact ${i}`,
    })),
    marked: [],
    paged: {
      changes: [{ added: 2, moved: 1, page: "Shop", removed: 0 }],
      corrections: 0,
      dropped: ["inf_glazier"],
      model: "codex/m/medium",
      retired: 1,
    },
    quota: "Codex quota: 40% used, resets 2026-10-27 08:16",
    retired: 1,
    screen:
      "Screens yesterday: Mac 6 h 10 (09:05–23:40), Phone 2 h 20 (08:00–22:10)",
    spent: [
      "Model use, backfill of 2026-10-16 13:00: under 1% of the quota, 812k tokens (600k cached)",
      "Model use, this night: +3% of the quota, 2.1M tokens (1.4M cached)",
    ],
  }) as unknown as Night & { paged: NonNullable<Night["paged"]> };

test("the success email includes every fact, counts pages and lists models once", () => {
  const { subject, text, html } = successReport(
    "2026-10-15",
    221_000,
    night(564)
  );
  expect(subject).toBe("Life · Nightly report · 15 Oct 2026");
  expect(text).toContain("What it found (564)");
  for (let i = 0; i < 564; i += 1) {
    expect(text).toContain(`- fact ${i} [Shop]`);
    expect(html).toContain(`>fact ${i}</div>`);
  }
  expect(text).not.toMatch(MORE);
  expect(text).toContain("codex/m/high, codex/m/medium");
  expect(text).toContain("6 episodes on 2 days");
  expect(text).toContain("observations retired: 1");
  expect(text).toContain("Pages no longer kept (git has them): inf_glazier");
  expect(text).toContain("3m 41s");
  expect(text).toContain("Shop: +2 added, 1 moved to Earlier, 0 removed");
  expect(text).toContain("75%");
  expect(text).toContain("Codex quota: 40% used");
  expect(text).toContain(
    "Model use, this night: +3% of the quota, 2.1M tokens (1.4M cached)"
  );
  expect(text).toContain("Last backup: 2026-10-15 05:00, 5.5 GB");
  expect(text).toContain("Archive: no failure");
  expect(html).not.toMatch(MORE);
  expect(html).toContain("the plumber");
  expect(html).toContain("OK · memory committed");
});

test("every report section includes all rows beyond the former 15-row cap", () => {
  const n = night(0);
  n.acted.actions = Array.from({ length: 20 }, (_, i) =>
    action({ after: { title: `action ${i}` } })
  );
  n.paged.changes = [];
  n.episodes.people = [];
  for (let i = 0; i < 20; i += 1) {
    n.acted.problems.push(`problem ${i}`);
    n.episodes.people.push({ name: `person ${i}`, relation: `relation ${i}` });
    n.paged.changes.push({
      added: i,
      moved: 1,
      page: `page ${i}`,
      removed: 0,
    });
  }
  const { text, html } = successReport("2026-10-15", 1000, n);
  for (const body of [text, html]) {
    for (let i = 0; i < 20; i += 1) {
      for (const label of ["problem", "action", "relation", "page"]) {
        expect(body).toContain(`${label} ${i}`);
      }
    }
    expect(body).not.toMatch(MORE);
  }
  expect(text).toContain("Actions (40)");
  expect(text).toContain("New people (20)");
  expect(text).toContain("What changed (20)");
});

test("the Actions section lists problems first, then each action with his words; no section when there is nothing", () => {
  const n = night(1);
  expect(successReport("2026-10-15", 1000, n).html).not.toContain("Actions");
  n.acted = {
    actions: [action({}), action({ error: "boom", result: "failed" })],
    problems: ["Reminders: helper unavailable"],
  };
  const { subject, text, html } = successReport("2026-10-15", 1000, n);
  expect(isNightlySubject(subject)).toBe(true);
  expect(text).toContain(
    "Actions (3)\n- Problem: Reminders: helper unavailable\n"
  );
  expect(text).toContain(" · add: “Buy checked baggage” in Travel ←");
  expect(html).toContain("write that down in the to-dos");
  expect(html).toContain("FAILED: boom");
});

test("the Birthdays section comes first, each name with when; none when no birthday is near", () => {
  const n = night(1);
  expect(successReport("2026-10-15", 1000, n).text).not.toContain("Birthdays");
  n.birthdays = [{ name: "Ana", relation: "17 Oct (in 2 days, turns 30)" }];
  const { text } = successReport("2026-10-15", 1000, n);
  expect(text).toContain("Birthdays (1)\n- Ana: 17 Oct (in 2 days, turns 30)");
  expect(text.indexOf("Birthdays")).toBeLessThan(text.indexOf("What it found"));
});

const check = (
  guess: string,
  ridesOn: RequestForOwner["ridesOn"]
): RequestForOwner => ({
  about: ["+33600000001"],
  asker: "life",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: "> see you Friday\n\n*whatsapp, 7 Sep*",
  deadline: null,
  draft: null,
  goal: null,
  group: "guessed person",
  kind: "person",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [
    { id: "this-is", label: "Yes", takes: null },
    { id: "not-this-person", label: "No", takes: null },
  ],
  question: guess,
  ref: `person:${guess}`,
  ridesOn,
  said: null,
  since: null,
  subject: null,
  title: "Know who someone is",
});

test("the Checks section lists every row in the order given, after Birthdays, with one note; left out when none", () => {
  const n = night(1);
  const none = successReport("2026-10-15", 1000, n);
  expect(none.text).not.toContain("Checks (");
  expect(none.text).not.toContain("tell Life in a chat");
  n.birthdays = [{ name: "Ana", relation: "17 Oct" }];
  n.requestsForOwner = Array.from({ length: 40 }, (_, i) =>
    check(`Life thinks this is Zed ${i}, a plumber (80% sure)`, {
      matterIds: [],
      matters: i === 0 ? 2 : 0,
      observations: i === 0 ? 3 : 1,
      pages: 0,
    })
  );
  const { text, html } = successReport("2026-10-15", 1000, n);
  expect(text).toContain(
    "Checks (40)\n- Life thinks this is Zed 0, a plumber (80% sure): > see you Friday\n\n*whatsapp, 7 Sep* · settles 3 observations and 2 open matters\n- Life thinks this is Zed 1, a plumber (80% sure): > see you Friday\n\n*whatsapp, 7 Sep* · settles 1 observation"
  );
  expect(text).not.toContain("more");
  expect(text).toContain("Zed 39,");
  expect(text.indexOf("Birthdays")).toBeLessThan(text.indexOf("Checks ("));
  expect(text.indexOf("Checks (")).toBeLessThan(text.indexOf("What it found"));
  expect(text).not.toContain("this-is");
  expect(html.match(/tell Life in a chat or the app/g)).toHaveLength(1);
});

test("Waiting on you comes first with every open request; the Checks section holds none", () => {
  const n = night(1);
  expect(successReport("2026-10-15", 1000, n).text).not.toContain(
    "Waiting on you"
  );
  const ownerRequest = (i: number): RequestForOwner => ({
    about: [],
    asker: "planner",
    at: "2026-10-15T08:00:00.000Z",
    cardVersion: "0000000000000000",
    clips: [],
    confirm: [],
    context: null,
    deadline: "2026-10-16T08:00:00.000Z",
    draft: i === 0 ? { text: "Can you come Friday?", to: "Kit" } : null,
    goal: null,
    group: "agent question",
    kind: "agent question",
    lifeLinks: [],
    likelyPeople: [],
    // The link it was asked with (the asker's old session); the email links its holder's now (`session`).
    links: [`https://example.com/asked/${i}`],
    matter: null,
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [
      { id: "yes", label: "Book it", takes: null },
      { id: "no", label: "Skip", takes: null },
    ],
    question: `Book plumber ${i}?`,
    ref: `dec_00000000000${i}`,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    said: null,
    session: `https://example.com/session/${i}`,
    since: null,
    subject: null,
    title: `Fix the boiler ${i}`,
  });
  n.birthdays = [{ name: "Ana", relation: "17 Oct" }];
  n.requestsForOwner = [
    ...Array.from({ length: 9 }, (_, i) => ownerRequest(i)),
    check("Life thinks this is Zed, a plumber (80% sure)", {
      matterIds: [],
      matters: 0,
      observations: 1,
      pages: 0,
    }),
  ];
  const { text } = successReport("2026-10-15", 1000, n);
  expect(text).toContain(
    'Waiting on you (9)\n- Fix the boiler 0: Book plumber 0? · Draft to Kit: "Can you come Friday?" · Recommended: Book it · by 2026-10-16 '
  );
  expect(text).toContain("· asked by planner · https://example.com/session/8");
  expect(text).not.toContain("https://example.com/asked/");
  expect(text.indexOf("Waiting on you")).toBeLessThan(
    text.indexOf("Birthdays")
  );
  expect(text).toContain("Checks (1)\n- Life thinks this is Zed");
  // The Agents section comes second, each row as given.
  n.agents = [
    { name: "agt_000000000001 [waiting] Bakery order", relation: "claude" },
    {
      name: "daily-plan · 2026-10-15",
      relation: "Plan ready · https://example.com/p",
    },
  ];
  const withAgents = successReport("2026-10-15", 1000, n).text;
  expect(withAgents).toContain(
    "Agents (2)\n- agt_000000000001 [waiting] Bakery order: claude\n- daily-plan · 2026-10-15: Plan ready"
  );
  expect(withAgents.indexOf("Waiting on you")).toBeLessThan(
    withAgents.indexOf("Agents (2)")
  );
  expect(withAgents.indexOf("Agents (2)")).toBeLessThan(
    withAgents.indexOf("Birthdays")
  );
});

test("the HTML email escapes everything that comes from data", () => {
  const n = night(1);
  n.keyObservations[0] = {
    id: "obs_0",
    page: "<b>Pg</b>",
    text: `<script>alert("x")</script> & co`,
  };
  n.episodes.people[0] = { name: "A&B", relation: "<i>x</i>" };
  const { html } = successReport("2026-10-15", 1000, n);
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<b>Pg</b>");
  expect(html).toContain(
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co"
  );
  expect(html).toContain("A&amp;B");
});

test("the failure email names the step, plainly, and shows the error", () => {
  const { subject, text, html } = failureReport(
    "2026-10-15T10:00:00.000Z",
    1000,
    "extract",
    "2 <failed>"
  );
  expect(subject).toBe("Life · 15 Oct · failed at extract");
  expect(text).toContain("2 <failed>");
  expect(html).toContain("Stopped at extract");
  expect(html).toContain("2 &lt;failed&gt;");
  expect(html).not.toContain("What it found");
});

test("a failed action's alert carries his words and the error", () => {
  const mail = actFailedReport(
    action({
      error: "Reminders helper unavailable outside Life.app",
      result: "failed",
    })
  );
  expect(mail.subject).toBe("Life · could not add: Buy checked baggage");
  expect(mail.text).toContain("Reminders helper unavailable");
  expect(mail.text).toContain("write that down in the to-dos");
});

test("the report counts the key observations it lists, not every new observation", () => {
  const n = night(3);
  (n as { observed: number }).observed = 90;
  const { html, text } = successReport("2026-10-18", 1000, n);
  expect(html).toContain("3 new key observations");
  expect(text).toContain("What it found (3)");
  expect(text).toContain("90 new observations since the last night");
});

test("the success email says the window it read and counts the new observations", () => {
  // The voice server set up: the night says how its watcher stands.
  const token = process.env.VOICE_TOKEN;
  process.env.VOICE_TOKEN = "test-token";
  try {
    const n = night(1);
    (n as { observed: number }).observed = 7;
    const { text } = successReport("2026-10-18", 1000, n);
    expect(text).toContain("Read 12 Oct–18 Oct: 9 units");
    expect(text).toContain("7 new observations since the last night");
    // A failed files call or a missing tool is told here, never a failed night.
    expect(text).toContain(
      "Files: 4 described, 2 read by code, 1 copied; 1 call failed (a file still not described stays a tag until the next night); not on PATH: pdftotext"
    );
    // The night reads the voice server from the watcher's store as it stands: a stopped watcher is said here, judged as the
    // report is written, however long the night took (29 Oct: a 20-minute night said a polling watcher was not).
    const health = (lastOkAt: string | null) =>
      writeJson(WATCHER_HEALTH, {
        ...{ consecutiveErrors: 0, cursor: "1", lagSec: 0, lastError: null },
        lastOkAt,
        lastPollAt: clock().toISOString(),
      });
    health(clock().toISOString());
    expect(successReport("2026-10-18", 1000, n).text).toContain(
      "Voice server: the watcher is polling"
    );
    health(new Date(clock().getTime() - 20 * MIN).toISOString());
    expect(successReport("2026-10-18", 1000, n).text).toContain(
      "the watcher is NOT POLLING (last good poll "
    );
    health(null);
    expect(successReport("2026-10-18", 1000, n).text).toContain(
      "the watcher is NOT POLLING (last good poll never)"
    );
  } finally {
    if (token === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = token;
    }
  }
});

test("a send goes out once per id: a second one with the same id is skipped", async () => {
  const mail = actFailedReport(action({ error: "boom", result: "failed" }));
  // An instant in its key makes no colon in the page's name: Windows refuses one.
  const once = "test/2026-12-28T10:00:00.000Z";
  expect(await sendReport(once, mail)).toEndWith(
    "test-2026-12-28T10-00-00.000Z.html"
  );
  expect(await sendReport(once, mail)).toBeNull();
  markTold(["test/loop"]);
  expect(await sendReport("test/loop", mail)).toBeNull();
});

test("nightly-report-by-email: the page is always kept, its email tried once a night and only while he has it on", async () => {
  const before = settings().nightlyReportAccount;
  const mail = { html: "<p>hi</p>", subject: "s", text: "hi" };
  const spawned = spyOn(proc, "execOk").mockResolvedValue("");
  const send = mock<typeof mailNightlyReport>();
  try {
    const tick = scheduleAt(new Date("2026-12-28T05:30:00.000Z"));
    recordState(tick, true);
    const deliver = async (day: string, run: string) => {
      const page = await deliverNightlyReport({ day, run, tick }, mail, send);
      expect(page).toEndWith(`nightly-${run}.html`);
      return readState(tick);
    };
    setSettings({ nightlyReportAccount: undefined });
    expect((await deliver("2026-12-26", "off"))?.deliveryTo).toBeUndefined();
    expect(send).not.toHaveBeenCalled();

    setSettings({ nightlyReportAccount: "ada@example.com" });
    // The try is on disk before Gmail is asked.
    send.mockImplementation(() => {
      expect(readState(tick)?.deliveryTriedFor).toBe("2026-12-26");
      return Promise.resolve("gmail:1");
    });
    expect(await deliver("2026-12-26", "on")).toMatchObject({
      deliveryTo: "ada@example.com",
    });
    expect(readState(tick)?.deliveryError).toBeUndefined();
    expect(send).toHaveBeenLastCalledWith("ada@example.com", {
      ...mail,
      file: "nightly-on.html",
    });
    // Gmail never said: tried once, never again, by another run of the same day either.
    send.mockRejectedValue(new Error("may have gone: read Sent"));
    expect((await deliver("2026-12-27", "unsure"))?.deliveryError).toBe(
      "may have gone: read Sent"
    );
    await deliver("2026-12-27", "forced");
    expect(send).toHaveBeenCalledTimes(2);
    // His pick: the report never notifies.
    expect(spawned).not.toHaveBeenCalled();
  } finally {
    spawned.mockRestore();
    setSettings({ nightlyReportAccount: before });
  }
});

// 19 Dec 2026: a suite run showed him a real "STUCK" lock notification.
test("a report kept on the Mac during a test run writes its page but never notifies his real Mac", async () => {
  const spawned = spyOn(proc, "execOk").mockResolvedValue(undefined as never);
  try {
    const page = await sendReport(
      "test/on-mac",
      actFailedReport(action({ error: "boom", result: "failed" }))
    );
    expect(page).toEndWith("test-on-mac.html");
    expect(spawned).not.toHaveBeenCalled();
  } finally {
    spawned.mockRestore();
  }
});

test("what happened and is over is told once here; what is broken now is broken setup's", () => {
  const card = (id: string, tone: "bad" | "warn", over = {}) => ({
    group: "capture" as const,
    headline: "it broke",
    id,
    name: id,
    tone,
    word: "failed",
    ...over,
  });
  const looped = { at: "2026-10-19T10:00:00.000Z" };
  const cards = [
    card("gmail", "bad"),
    card("spoken-answer", "bad"),
    card("spoken-recording", "bad"),
    card("crashes", "bad", { ...looped, word: "looping" }),
    card("email", "warn"),
  ];
  expect(redCards(cards).map((c) => c.id)).toEqual([
    "gmail",
    "spoken-recording",
    "crashes",
  ]);
  expect(pastCards(cards).map((c) => c.id)).toEqual(["spoken-answer"]);
  const ended = [card("crashes", "warn", { ...looped, word: "looped" })];
  expect(redCards(ended)).toEqual([]);
  expect(pastCards(ended)).toHaveLength(1);
  expect(pastReport("2026-10-19T10:00:00.000Z", ended).text).toContain(
    "it broke"
  );
});

test("a loop he already heard of is left out of what is said of a new unanswered request", async () => {
  const now = new Date("2026-10-19T12:00:00.000Z");
  const card = (id: string, word: string) => ({
    at: "2026-10-19T10:00:00.000Z",
    group: "outputs" as const,
    headline: "it broke",
    id,
    name: id,
    tone: "bad" as const,
    word,
  });
  const loop = card("crashes", "looped");
  const answer = card("spoken-answer", "failed");
  markTold([alertKeyOf(loop, now)]);
  expect(await untoldCards([loop, answer], now)).toEqual([answer]);
});

test("each ask is listed with what the memory holds of it", () => {
  const n = {
    ...night(0),
    marked: [
      {
        name: "2026-10-15 20:36",
        relation: "“hey Life, I committed” → nothing held",
      },
    ],
  };
  const { text } = successReport("2026-10-15", 1000, n);
  expect(text).toContain("Told Life (1)");
  expect(text).toContain("nothing held");
});

test.skipIf(WINDOWS)(
  "a notification's words are the script's arguments, never its text",
  () => {
    const title = 'Life · "night" \u0007 done';
    const body = 'end run\ndisplay dialog "x"';
    const args = notifyArgs(title, body);
    expect(args.slice(-2)).toEqual([title, body]);
    expect(args.slice(0, -2).join(" ")).not.toContain("night");
  }
);

// His ask of 16 Nov 2026: what got done shows, whoever closed it (him, an agent, a tick, a link found by Life).
test("the Done section lists the matters that ended on the night's day, and how; left out when none", () => {
  const n = night(1);
  expect(successReport("2026-10-15", 1000, n).text).not.toContain("Done (");
  n.done = [
    {
      name: "Mend Gran's watch",
      relation: 'Post the watch back (ended 2026-10-15: "posted by the agent")',
    },
  ];
  const { text } = successReport("2026-10-15", 1000, n);
  expect(text).toContain("Done (1)\n- Mend Gran's watch: Post the watch back");
});

test("the night can report current work while pages wait for reserve", () => {
  const { text } = successReport("2026-10-15", 1000, {
    ...night(1),
    paged: null,
  });
  expect(text).toContain("Pages paused");
});
