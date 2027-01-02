import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, HOUR, MIN } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import { fixesOf } from "../../memory/owner-requests/fix-owner-requests";
import { providerOf } from "../../models/llm";
import { turnedOffSetupOf } from "../integrations/integrations";
import {
  accessCheckOf,
  aiCheckOf,
  backupCheckOf,
  reportCheckOf,
  bridgesDownOf,
  googleCheckOf,
  lookForBrokenSetup,
  nightCheckOf,
  screenCheckOf,
} from "../status/look-for-broken-setup";
import type {
  Check,
  KeptBroken,
  Part,
  RedCard,
  SetupRead,
} from "./broken-setup";
import {
  debouncedRedCards,
  keptAfter,
  readBroken,
  readConfirmedRed,
  recordRedCards,
  RED_CARD_DEBOUNCE_MS,
} from "./broken-setup";
import type { MissingSetup } from "./job-status";

const NOW = Date.parse("2026-12-23T09:00:00.000Z");
const WORKS: SetupRead = {
  access: "works",
  ai: { check: "works", isSignedOut: false, name: "Claude" },
  backup: { check: "works" },
  google: "works",
  night: { check: "works" },
  now: NOW,
  red: [],
  screen: { check: "works" },
  report: { check: "works" },
  signedOut: [],
  voice: "works",
  watcher: "works",
};
const NOTHING: KeptBroken = { lookedAt: NOW, problems: [], worked: [] };
const EVERYTHING_WORKED = keptAfter(NOTHING, WORKS);
const found = (over: Partial<SetupRead>, before = EVERYTHING_WORKED) =>
  keptAfter(before, { ...WORKS, ...over }).problems;
const refs = (over: Partial<SetupRead>, before = EVERYTHING_WORKED) =>
  found(over, before).map((p) => p.ref);
const AI_GONE = {
  ai: { check: "broken", isSignedOut: true, name: "Claude" },
} as const;
const ALL_BROKEN: Partial<SetupRead> = {
  ...AI_GONE,
  access: "broken",
  backup: { check: "broken", problem: "gone" },
  google: "broken",
  // Its own words only once the AI works: a night that can't ask it is the AI's problem.
  night: { check: "broken", problem: "failed" },
  signedOut: [{ label: "WhatsApp", name: "whatsapp" }],
  voice: "broken",
  watcher: "broken",
};
/** Every thing with a check of its own, all saying `check`. */
const all = (check: Check): Partial<SetupRead> => ({
  access: check,
  ai: { check, isSignedOut: false, name: "Claude" },
  backup: { check },
  google: check,
  night: { check },
  report: { check },
  screen: { check },
  voice: check,
  watcher: check,
});

test("an unread disk probe never raises or clears lost access", () => {
  const unread = { access: accessCheckOf(undefined) };
  expect(refs(unread)).toEqual([]);
  const denied = keptAfter(EVERYTHING_WORKED, {
    ...WORKS,
    access: accessCheckOf("missing"),
  });
  expect(refs(unread, denied)).toEqual(["fix:broken/access"]);
  expect(refs({ access: accessCheckOf("done") }, denied)).toEqual([]);
});

test("each thing that worked and stopped is broken, most serious first", () => {
  expect(refs({})).toEqual([]);
  expect(found(ALL_BROKEN).map((p) => [p.ref, p.title])).toEqual([
    ["fix:broken/ai", "Life can’t learn right now"],
    ["fix:broken/access", "Life can’t read your messages"],
    ["fix:broken/voice", "Voice stopped working"],
    ["fix:broken/watcher", "Life stopped checking for news"],
    ["fix:signed-out/whatsapp", "WhatsApp is signed out"],
    ["fix:broken/google", "Google is signed out"],
    ["fix:broken/backup", "Backup stopped"],
  ]);
  // A copy that was made but failed its check never says nothing is copied.
  expect(
    found({ backup: { check: "broken", problem: "unchecked" } })
  ).toMatchObject([
    {
      line: "The last backup was made, but checking it failed.",
      title: "Backup couldn’t be checked",
    },
  ]);
});

test("nightly-report-by-email: a report that stopped arriving is said once, by Google's own line while he is signed out", () => {
  const failed = reportCheckOf({
    at: "2026-12-23T05:32:00.000Z",
    needsSignIn: true,
    state: "failed",
  });
  expect(found({ report: failed })).toMatchObject([
    {
      line: "Google needs you to sign in again.",
      ref: "fix:broken/report",
      title: "Your nightly report isn’t arriving",
    },
  ]);
  expect(refs({ google: "broken", report: failed })).toEqual([
    "fix:broken/google",
  ]);
  // It may well have arrived: nothing is said of a send Gmail never answered.
  expect(
    refs({
      report: reportCheckOf({
        at: "2026-12-23T05:32:00.000Z",
        state: "unsure",
      }),
    })
  ).toEqual([]);
  expect(reportCheckOf(undefined).check).toBe("off");
});

test("only a clear answer changes anything: unread raises nothing and clears nothing; works, or turned off, clears", () => {
  expect(refs(all("unread"))).toEqual([]);
  expect(refs(all("off"))).toEqual([]);
  // A new install: what never worked is a step of setup.
  expect(
    refs(
      { ...AI_GONE, access: "broken", voice: "broken", watcher: "off" },
      NOTHING
    )
  ).toEqual([]);

  // Regression (#4994): an offline look said "Working again", and the next one told him twice.
  const broken = keptAfter(EVERYTHING_WORKED, { ...WORKS, ...ALL_BROKEN });
  for (const p of broken.problems) {
    p.isShown = true;
    p.isTold = true;
  }
  const own = broken.problems.filter(
    (p) => !p.ref.startsWith("fix:signed-out")
  );
  expect(found(all("unread"), broken)).toEqual(own);
  expect(found(all("works"), broken)).toEqual([]);
  expect(found(all("off"), broken)).toEqual([]);
});

test("what each thing's own read says: no answer, offline or a failed read is unread, never signed out nor fixed", () => {
  const account = (valid: boolean, isUnchecked?: true) => ({
    address: "sam@example.com",
    scopes: [],
    valid,
    ...(isUnchecked && { isUnchecked }),
  });
  expect([
    googleCheckOf([account(true)], false, true),
    googleCheckOf([account(true), account(false)], false, true),
    googleCheckOf([account(false), account(false, true)], false, true),
    googleCheckOf([account(true), account(false, true)], false, true),
    googleCheckOf([], true, true),
    googleCheckOf([], false, true),
    // A revoked account left in gog with every Google source off.
    googleCheckOf([account(false)], false, false),
  ]).toEqual(["works", "broken", "broken", "unread", "unread", "off", "off"]);

  const engine = (
    name: "claude" | "openrouter",
    over: Partial<Parameters<typeof aiCheckOf>[0]>
  ) =>
    aiCheckOf(
      {
        credits: name === "openrouter" ? 10 : null,
        host: "example.com",
        installed: true,
        keys: [],
        online: true,
        signedIn: true,
        ...over,
      },
      providerOf(name).integration
    );
  expect(engine("claude", {}).check).toBe("works");
  expect(engine("claude", { signedIn: false })).toEqual({
    check: "broken",
    isSignedOut: true,
  });
  expect(engine("claude", { isUnread: true, signedIn: false }).check).toBe(
    "unread"
  );
  expect(engine("claude", { online: false }).check).toBe("unread");
  expect(engine("openrouter", { credits: 0 }).check).toBe("broken");
  expect(engine("openrouter", { credits: null, isUnread: true }).check).toBe(
    "unread"
  );
  // A key that may not read its balance still works.
  const key = { name: "openrouter", opens: "https://example.com", set: true };
  expect(engine("openrouter", { credits: null, keys: [key] }).check).toBe(
    "works"
  );

  const okAt = (ms: number) => ({ okAt: new Date(NOW - ms).toISOString() });
  const backup = (copy: Parameters<typeof backupCheckOf>[1], isOn = true) =>
    backupCheckOf(isOn, copy, new Date(NOW));
  expect(backup(okAt(HOUR)).check).toBe("works");
  expect(backup(okAt(3 * DAY))).toEqual({
    check: "broken",
    isNeverMade: false,
    problem: "late",
  });
  expect(backup({ error: "restic: no space left" })).toMatchObject({
    isNeverMade: true,
  });
  expect(backup({ error: "restic check exited 1", ...okAt(HOUR) })).toEqual({
    check: "broken",
    isNeverMade: false,
    problem: "unchecked",
  });
  // Its first copy not made yet, and one turned off after it failed.
  expect(backup({}).check).toBe("unread");
  expect(backup({ error: "old" }, false).check).toBe("off");
});

const dir = mkdtempSync(join(tmpdir(), "broken-setup-"));
const at = join(dir, "broken-setup.json");
afterEach(() => rmSync(at, { force: true }));

const redCard = (
  id: string,
  name: string,
  word: string,
  over: Partial<RedCard> = {}
): RedCard => ({
  group: "sources",
  headline: "",
  id,
  name,
  seenAt: NOW,
  word,
  ...over,
});

/** Looks every 5 minutes from `from` to `to`, minutes after `NOW`. */
const looks = async (
  over: Partial<SetupRead>,
  from: number,
  to: number,
  host: {
    here?: string[];
    isPaired?: boolean;
    isTaken?: boolean;
    marked?: string[];
    pushed: string[];
    worked?: Part[];
  }
) => {
  for (let m = from; m <= to; m += 5) {
    await lookForBrokenSetup({
      at,
      isPaired: () => host.isPaired ?? true,
      markTold: (keys) => {
        host.marked?.push(...keys);
        return Promise.resolve();
      },
      now: () => new Date(NOW + m * MIN),
      push: (ref) => {
        host.pushed.push(ref);
        return Promise.resolve(host.isTaken ?? true);
      },
      read: () => Promise.resolve({ ...WORKS, ...over, now: NOW + m * MIN }),
      readWorked: () => Promise.resolve(host.worked ?? []),
      tellHere: (title, body) => {
        host.here?.push(`${title} | ${body}`);
        return Promise.resolve();
      },
    });
  }
};

test("a problem shows and is told once, only past Life's own repair, and again only once it broke anew", async () => {
  const pushed: string[] = [];
  // Before it ever worked, it is a step of setup.
  await looks(AI_GONE, -60, -10, { pushed });
  await looks({}, -5, -5, { pushed });
  await looks(AI_GONE, 0, 5, { pushed });
  expect([pushed, readBroken(at)]).toEqual([[], []]);
  await looks(AI_GONE, 10, 60, { pushed });
  expect(pushed).toEqual(["fix:broken/ai"]);
  // The words his phone reads by the push's id are a fix ask of the same ref.
  expect(
    fixesOf(
      [],
      undefined,
      "2026-12",
      undefined,
      undefined,
      false,
      readBroken(at)
    )
  ).toMatchObject([
    {
      question: "Claude is signed out. Nothing new is added to your memory.",
      ref: "fix:broken/ai",
      title: "Life can’t learn right now",
    },
  ]);
  await looks({}, 65, 65, { pushed });
  expect(readBroken(at)).toEqual([]);
  await looks(AI_GONE, 70, 80, { pushed });
  expect(pushed).toEqual(["fix:broken/ai", "fix:broken/ai"]);
});

test("a refused push is tried again; a look that fails changes nothing; one after a sleep starts the wait anew", async () => {
  const pushed: string[] = [];
  await looks({}, -5, -5, { pushed });
  await looks(AI_GONE, 0, 15, { isTaken: false, pushed });
  expect(pushed).toHaveLength(2);
  await expect(
    lookForBrokenSetup({
      at,
      isPaired: () => true,
      markTold: () => Promise.resolve(),
      now: () => new Date(NOW + 20 * MIN),
      push: () => Promise.resolve(true),
      read: () => Promise.reject(new Error("no answer")),
      readWorked: () => Promise.resolve([]),
      tellHere: () => Promise.resolve(),
    })
  ).rejects.toThrow("no answer");
  expect(readBroken(at)).toHaveLength(1);
  await looks(AI_GONE, 20, 30, { pushed });
  expect(pushed).toHaveLength(3);

  rmSync(at, { force: true });
  await looks({}, -5, -5, { pushed });
  await looks(AI_GONE, 0, 5, { pushed });
  await looks(AI_GONE, 500, 505, { pushed });
  expect(pushed).toHaveLength(3);
  await looks(AI_GONE, 510, 510, { pushed });
  expect(pushed).toHaveLength(4);
});

test("a failing backup shows, and notifies only once it lasts a day; a signed-out network keeps its own fix ask", async () => {
  const pushed: string[] = [];
  const over = {
    backup: { check: "broken", problem: "gone" } as const,
    signedOut: [{ label: "WhatsApp", name: "whatsapp" }],
  };
  await looks(over, 0, 60, { pushed });
  expect(pushed).toEqual(["fix:signed-out/whatsapp"]);
  expect(readBroken(at).map((b) => b.ref)).toEqual(["fix:broken/backup"]);
  await looks(over, 65, 24 * 60, { pushed });
  expect(pushed).toEqual(["fix:signed-out/whatsapp", "fix:broken/backup"]);
});

test("what was already broken at the first look reaches him by what it left, a file that doesn't parse included; a new install stays quiet", async () => {
  // Regression (#4994): with nothing kept, an AI signed out before the update was a step of setup for ever.
  const pushed: string[] = [];
  await looks(AI_GONE, 0, 30, { pushed });
  expect(pushed).toEqual([]);
  await Bun.write(at, "{");
  await looks(AI_GONE, 0, 30, { pushed, worked: ["ai"] });
  expect(pushed).toEqual(["fix:broken/ai"]);
});

test("several networks signed out at the first look are one notification; one that follows has its own", async () => {
  const pushed: string[] = [];
  const network = (label: string) => ({ label, name: label.toLowerCase() });
  const two = [network("WhatsApp"), network("Instagram")];
  await looks({ signedOut: two }, 0, 30, { pushed });
  expect(pushed).toEqual(["fix:signed-out/whatsapp"]);
  await looks({ signedOut: [...two, network("LINE")] }, 35, 60, { pushed });
  expect(pushed).toEqual(["fix:signed-out/whatsapp", "fix:signed-out/line"]);
});

test("screen-words-missing-setup: a permission or text reading taken back names itself and its step, told once, and ends once repaired or off", async () => {
  const gone = (missing: MissingSetup): Partial<SetupRead> => ({
    screen: { check: "broken", missing },
  });
  expect(found(gone("screen_recording"))).toMatchObject([
    {
      line: "Your computer took back Screen Recording.",
      ref: "fix:broken/computer_screen",
      title: "Life stopped remembering your screen",
    },
  ]);
  expect(found(gone("text_reading"))).toMatchObject([
    { line: "Windows can’t read text in your language." },
  ]);
  // Declined when he turned it on: it never worked, so it stays a step of setup.
  expect(refs(gone("screen_recording"), NOTHING)).toEqual([]);
  const pushed: string[] = [];
  await looks({}, 0, 0, { pushed });
  await looks(gone("screen_recording"), 5, 120, { pushed });
  expect(pushed).toEqual(["fix:broken/computer_screen"]);
  // A helper that fails otherwise meanwhile neither repairs nor repeats it.
  await looks({ screen: { check: "unread" } }, 125, 130, { pushed });
  expect(readBroken(at)).toHaveLength(1);
  await looks({}, 135, 135, { pushed });
  expect(readBroken(at)).toEqual([]);
  await looks(gone("screen_recording"), 140, 150, { pushed });
  expect(readBroken(at)).toHaveLength(1);
  await looks({ screen: { check: "off" } }, 155, 155, { pushed });
  expect(readBroken(at)).toEqual([]);
});

test("screen-words-missing-setup: only what the job itself read as missing is broken setup, on this computer and while it is on", () => {
  const on = { remembersWords: true };
  const job = (over: Partial<Parameters<typeof screenCheckOf>[1]>) => ({
    every: 1000,
    name: "screen-words",
    pid: 1,
    state: "failed" as const,
    timeout: 1000,
    ...over,
  });
  const missing = job({ missingSetup: "screen_recording" });
  expect(screenCheckOf(on, missing)).toEqual({
    check: "broken",
    missing: "screen_recording",
  });
  expect(screenCheckOf(on, job({ lastError: "Screen Recording" }))).toEqual({
    check: "unread",
  });
  expect(screenCheckOf(on, job({ state: "ok" }))).toEqual({ check: "works" });
  expect(screenCheckOf(on, undefined)).toEqual({ check: "unread" });
  for (const screen of [
    undefined,
    { remembersWords: false },
    { remembersWords: true, source: "satellite" as const },
  ]) {
    expect(screenCheckOf(screen, missing)).toEqual({ check: "off" });
  }
});

test("turned-off-setup: a source he switched off is named, so the line leaves without saying it works again", () => {
  const { sources } = readSettings();
  setSettings({ sources: ["whatsapp"] });
  try {
    const off = turnedOffSetupOf();
    expect(off).toContain("fix:signed-out/telegram");
    expect(off).toContain("fix:broken/source/telegram");
    expect(off).toContain("fix:broken/voice");
    expect(off).toContain("fix:broken/computer_screen");
    expect(off).not.toContain("fix:signed-out/whatsapp");
    expect(off).not.toContain("fix:broken/source/whatsapp");
  } finally {
    setSettings({ sources });
  }
});

test("downed messaging bridges are detected on the 5-min look, surface in readBroken, push after REPAIR_MS, and never duplicate signedOut or red cards", async () => {
  const checks = new Map([
    [
      "whatsapp",
      {
        isAdded: true as const,
        ok: false,
        text: "whatsapp bridge not answering",
      },
    ],
    [
      "telegram",
      {
        isAdded: true as const,
        needsSignIn: true as const,
        ok: false,
        text: "not signed in",
      },
    ],
    [
      "instagram",
      {
        isAdded: true as const,
        needsKeys: true as const,
        ok: false,
        text: "needs your app keys",
      },
    ],
    [
      "line",
      {
        isAdded: true as const,
        ok: true,
        signedIn: true,
        text: "bridge running",
      },
    ],
  ]);
  const nets = [
    { label: "WhatsApp", name: "whatsapp" },
    { label: "Telegram", name: "telegram" },
    { label: "Instagram", name: "instagram" },
    { label: "LINE", name: "line" },
  ];
  expect(bridgesDownOf(checks, [], nets, () => true)).toEqual([
    { label: "WhatsApp", name: "whatsapp" },
  ]);
  // Already in signedOut -> not duplicated as bridgesDown.
  expect(
    bridgesDownOf(checks, [{ name: "whatsapp" }], nets, () => true)
  ).toEqual([]);
  // Turned off source -> ignored.
  expect(bridgesDownOf(checks, [], nets, (n) => n.name !== "whatsapp")).toEqual(
    []
  );

  const pushed: string[] = [];
  const down = { bridgesDown: [{ label: "WhatsApp", name: "whatsapp" }] };
  await looks(down, 0, 5, { pushed });
  expect([pushed, readBroken(at)]).toEqual([[], []]);
  await looks(down, 10, 20, { pushed });
  expect(pushed).toEqual(["fix:broken/source/whatsapp"]);
  expect(readBroken(at)).toEqual([
    {
      line: "Its messages don’t reach Life.",
      ref: "fix:broken/source/whatsapp",
      title: "WhatsApp stopped answering",
    },
  ]);

  // A confirmed red card for the same bridge says nothing more, then or just after it is back.
  const red = [
    redCard("whatsapp", "WhatsApp", "stopped", { seenAt: NOW + 24 * MIN }),
  ];
  await looks({ ...down, red }, 25, 25, { pushed });
  expect(readBroken(at).map((b) => b.ref)).toEqual([
    "fix:broken/source/whatsapp",
  ]);
  expect(pushed).toHaveLength(1);

  // Recovers when the bridge comes back up.
  await looks({ red }, 30, 30, { pushed });
  expect(readBroken(at)).toEqual([]);
});

test("debouncedRedCards suppresses single-tick transient bursts and keeps sustained ones (#2269)", () => {
  const redAt = join(dir, "red-cards.json");
  const gmailRed = {
    group: "sources" as const,
    headline: "gog failed: unknown flag -i",
    id: "gmail",
    name: "Gmail",
    tone: "bad" as const,
    word: "unreadable",
  };
  const notesRed = {
    group: "sources" as const,
    headline: "Full Disk Access blip",
    id: "notes",
    name: "Notes",
    tone: "bad" as const,
    word: "unreadable",
  };
  const t0 = Date.now() - RED_CARD_DEBOUNCE_MS - 60_000;
  // First tick: transient burst recorded, nothing confirmed yet.
  expect(recordRedCards([gmailRed, notesRed], t0, redAt)).toEqual([]);
  // A single sighting is never confirmed, however long ago it was.
  expect(readConfirmedRed(redAt)).toEqual([]);
  // Next tick after debounce: notes recovered (pruned), gmail stayed broken (confirmed).
  const t1 = t0 + RED_CARD_DEBOUNCE_MS + 1000;
  const confirmed = recordRedCards([gmailRed], t1, redAt);
  expect(confirmed.map((c) => c.id)).toEqual(["gmail"]);
  const [shown] = readConfirmedRed(redAt);
  expect(shown).toMatchObject({ id: "gmail", word: "unreadable" });
  // Recovery clears it.
  expect(recordRedCards([], t1 + 60_000, redAt)).toEqual([]);
  expect(readConfirmedRed(redAt)).toEqual([]);
  // Pure helper also lets crash-loop cards alert immediately.
  const crash = {
    at: new Date(t1).toISOString(),
    group: "capture" as const,
    headline: "restarted 5 times",
    id: "crashes",
    name: "Crashes",
    tone: "bad" as const,
    word: "looping",
  };
  expect(debouncedRedCards([crash], { cards: {} }, t1).confirmed).toEqual([
    crash,
  ]);
});

test("a red card he can act on is one more broken setup, told at once; one whose cause is already said adds nothing", async () => {
  const pushed: string[] = [];
  const gmail = (seen: number) =>
    redCard("gmail", "Gmail", "unreadable", {
      coveredBy: ["fix:broken/google"],
      headline: "gog failed: unknown flag -i",
      seenAt: NOW + seen * MIN,
    });
  await looks({}, -5, -5, { pushed });
  // Its cause can't be read: nothing new is said.
  await looks({ google: "unread", red: [gmail(0)] }, 0, 0, { pushed });
  expect(readBroken(at)).toEqual([]);
  // Google signed out and Gmail unreadable are one problem.
  await looks({ google: "broken", red: [gmail(4)] }, 5, 20, { pushed });
  expect(pushed).toEqual(["fix:broken/google"]);
  // Google works again: the card seen while it didn't says nothing of now, until the next tick.
  await looks({ red: [gmail(4)] }, 25, 40, { pushed });
  expect(pushed).toEqual(["fix:broken/google"]);
  expect(readBroken(at)).toEqual([]);
  // Seen again since: its own, already past its wait, and never the program's own words.
  await looks({ red: [gmail(41)] }, 45, 45, { pushed });
  expect(pushed).toEqual(["fix:broken/google", "fix:broken/source/gmail"]);
  expect(readBroken(at)).toEqual([
    {
      line: "Nothing new from it reaches Life.",
      ref: "fix:broken/source/gmail",
      title: "Life can’t read Gmail",
    },
  ]);
  // The ticks stop: what is known stays. Turned off: it goes at once.
  for (let m = 50; m <= 200; m += 5) {
    await looks({ red: [gmail(41)] }, m, m, { pushed });
  }
  expect(readBroken(at)).toHaveLength(1);
  expect(pushed).toHaveLength(2);
  await looks({ red: [{ ...gmail(41), isOff: true }] }, 205, 205, { pushed });
  expect(readBroken(at)).toEqual([]);
});

test("every other red card reaches him in plain words, one added later included; two of the same words are one", () => {
  const other = (id: string) =>
    redCard(id, id, "failed", { group: "life", headline: "launchd exit 78" });
  expect(
    found({
      red: ["agents", "archive", "truth", "crashes", "new-thing"].map(other),
    }).map((p) => [p.ref, p.title])
  ).toEqual([
    ["fix:broken/card/agents", "Your agents stopped"],
    ["fix:broken/card/archive", "Life stopped keeping copies"],
    ["fix:broken/card/truth", "Life can’t read what you told it"],
    ["fix:broken/card/tasks", "Life keeps stopping on a task"],
  ]);
  // His recordings: said unless voice or the watcher already is, the two cards of one cause once.
  const hears = {
    coveredBy: ["fix:broken/voice", "fix:broken/watcher"],
  };
  const hearing = [
    redCard("pendant", "Pendant", "phone not reporting", hears),
    redCard("voice-server", "voice server", "not polling", hears),
    redCard("watcher", "Watcher", "not polling", {
      ...hears,
      group: "capture",
    }),
    redCard("spoken-recording", "Hey Life", "overdue", {
      ...hears,
      group: "outputs",
    }),
  ];
  expect(refs({ red: hearing })).toEqual([
    "fix:broken/card/pendant",
    "fix:broken/card/hearing",
    "fix:broken/card/recording",
  ]);
  expect(refs({ red: hearing, voice: "broken" })).toEqual(["fix:broken/voice"]);
  expect(refs({ red: hearing, watcher: "unread" })).toEqual([]);
  expect(JSON.stringify(found({ red: [other("agents")] }))).not.toContain(
    "launchd"
  );
});

test("the night: out of tries or stuck is broken; tries left, or a long run while offline, says nothing", async () => {
  const now = new Date(NOW);
  const night = (
    state: Parameters<typeof nightCheckOf>[0],
    heldMs?: number,
    isReachable = true
  ) =>
    nightCheckOf(
      state,
      heldMs === undefined ? null : new Date(NOW - heldMs),
      now,
      () => Promise.resolve(isReachable)
    );
  const ok = { attempts: 1, status: "ok" } as const;
  expect(await night(ok)).toEqual({ check: "works" });
  expect(await night(undefined)).toEqual({ check: "off" });
  expect(await night({ attempts: 1, status: "failed" })).toEqual({
    check: "unread",
  });
  expect(await night({ attempts: 3, status: "failed" })).toEqual({
    check: "broken",
    problem: "failed",
  });
  expect(await night(ok, HOUR)).toEqual({ check: "works" });
  expect(await night(ok, 4 * HOUR)).toEqual({
    check: "broken",
    problem: "stuck",
  });
  expect(await night(ok, 4 * HOUR, false)).toEqual({ check: "unread" });
  // His AI signed out explains it: one problem, not two.
  const failed = { check: "broken", problem: "failed" } as const;
  expect(refs({ ...AI_GONE, night: failed })).toEqual(["fix:broken/ai"]);
  expect(refs({ night: failed })).toEqual(["fix:broken/card/night"]);
  // Already told, it stays through the AI's own trouble, and is not told anew after it.
  const pushed: string[] = [];
  await looks({}, -5, -5, { pushed });
  await looks({ night: failed }, 0, 15, { pushed });
  await looks({ ...AI_GONE, night: failed }, 20, 35, { pushed });
  await looks({ night: failed }, 40, 60, { pushed });
  expect(pushed).toEqual(["fix:broken/card/night", "fix:broken/ai"]);
});

test("with no phone, or one that can't be reached, the computer says it once, and the phone still gets it later", async () => {
  // Regression (28 Dec 2026): alerts by mail went nowhere on a computer without the mail key.
  const pushed: string[] = [];
  const here: string[] = [];
  await looks({}, -5, -5, { here, pushed });
  await looks({ voice: "broken" }, 0, 30, { here, isPaired: false, pushed });
  expect(pushed).toEqual([]);
  expect(here).toEqual([
    "Voice stopped working | Open Life on your computer. Your recordings are safe.",
  ]);
  // A phone paired since, its push refused: nothing more on the computer.
  await looks({ voice: "broken" }, 35, 35, { here, isTaken: false, pushed });
  expect(here).toHaveLength(1);
  await looks({ voice: "broken" }, 40, 60, { here, pushed });
  expect(pushed).toHaveLength(2);
  // Works, then broken anew: said again.
  await looks({}, 65, 65, { here, isPaired: false, pushed });
  await looks({ voice: "broken" }, 70, 80, { here, isPaired: false, pushed });
  expect(here).toHaveLength(2);
});

test("a computer notification that fails is tried again at the next look", async () => {
  await looks({}, -5, -5, { pushed: [] });
  await looks({ voice: "broken" }, 0, 5, { isPaired: false, pushed: [] });
  let tries = 0;
  const tellHere = () => {
    tries += 1;
    return tries === 1
      ? Promise.reject(new Error("no notification centre"))
      : Promise.resolve();
  };
  for (const m of [10, 15, 20]) {
    await lookForBrokenSetup({
      at,
      isPaired: () => false,
      markTold: () => Promise.resolve(),
      now: () => new Date(NOW + m * MIN),
      push: () => Promise.resolve(false),
      read: () =>
        Promise.resolve({ ...WORKS, now: NOW + m * MIN, voice: "broken" }),
      readWorked: () => Promise.resolve([]),
      tellHere,
    });
  }
  expect(tries).toBe(2);
});

test("a card confirmed early stays so while red, and leaves every other card's wait alone", () => {
  const redAt = join(dir, "red-early.json");
  const card = (id: string, word: string) => ({
    group: "capture" as const,
    headline: "",
    id,
    name: id,
    tone: "bad" as const,
    word,
  });
  const jobs = card("background-tasks", "failed");
  const mail = card("gmail", "unreadable");
  recordRedCards([mail], NOW, redAt);
  recordRedCards([jobs], NOW + MIN, redAt, 0, false);
  expect(readConfirmedRed(redAt).map((c) => c.id)).toEqual([
    "background-tasks",
  ]);
  recordRedCards([jobs, mail], NOW + 2 * MIN, redAt);
  expect(readConfirmedRed(redAt).map((c) => c.id)).toEqual([
    "background-tasks",
  ]);
  recordRedCards([jobs, mail], NOW + RED_CARD_DEBOUNCE_MS, redAt);
  expect(readConfirmedRed(redAt)).toHaveLength(2);
});

test("a cause that can never be read hides its cards a while, not for ever: a watcher that never wrote its record", async () => {
  const pushed: string[] = [];
  const watch = async (from: number, to: number) => {
    for (let m = from; m <= to; m += 5) {
      const watcher = redCard("watcher", "Watcher", "stopped", {
        coveredBy: ["fix:broken/voice", "fix:broken/watcher"],
        group: "capture",
        seenAt: NOW + (m - (m % 30)) * MIN,
      });
      await looks({ red: [watcher], watcher: "unread" }, m, m, { pushed });
    }
  };
  await watch(0, 85);
  expect(pushed).toEqual([]);
  await watch(90, 150);
  expect(pushed).toEqual(["fix:broken/card/hearing"]);
});

test("a crash loop counts as told only once a notification went out", async () => {
  const loop = redCard("crashes", "Crashes", "looping", {
    at: "2026-12-23T08:59:00.000Z",
    group: "capture",
  });
  const marked: string[] = [];
  await looks({}, -5, -5, { marked, pushed: [] });
  const tell = (isHeard: boolean, red = [loop]) =>
    lookForBrokenSetup({
      at,
      isPaired: () => false,
      markTold: (keys) => {
        marked.push(...keys);
        return Promise.resolve();
      },
      now: () => new Date(NOW),
      push: () => Promise.resolve(false),
      read: () => Promise.resolve({ ...WORKS, red }),
      readWorked: () => Promise.resolve([]),
      tellHere: () =>
        isHeard ? Promise.resolve() : Promise.reject(new Error("no answer")),
    });
  await tell(false);
  expect(marked).toEqual([]);
  await tell(true);
  expect(marked).toHaveLength(1);
  expect(marked[0]).toStartWith("alert/crashes/loop/");

  // A task he already heard of never speaks for a loop that joins it later.
  rmSync(at, { force: true });
  marked.length = 0;
  const task = redCard("background-tasks", "Background tasks", "failed", {
    group: "capture",
  });
  await tell(true, [task]);
  await tell(true, [task, loop]);
  expect(marked).toEqual([]);
});

test("a recording the computer can't read is not a silent phone, and unread questions are not a crash", () => {
  const titles = (card: RedCard) => found({ red: [card] }).map((p) => p.title);
  expect(titles(redCard("pendant", "Pendant", "unreadable"))).toEqual([
    "Life stopped hearing you",
  ]);
  expect(titles(redCard("pendant", "Pendant", "phone not reporting"))).toEqual([
    "Your phone stopped sending recordings",
  ]);
  const checks = redCard("fact-checks", "Fact checks", "unreadable", {
    group: "outputs",
  });
  const crash = redCard("crashes", "Crashes", "looping", { group: "capture" });
  expect(refs({ red: [checks, crash] })).toEqual([
    "fix:broken/card/questions",
    "fix:broken/card/tasks",
  ]);
});
