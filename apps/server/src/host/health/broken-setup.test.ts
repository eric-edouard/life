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
  aiCheckOf,
  backupCheckOf,
  bridgesDownOf,
  googleCheckOf,
  lookForBrokenSetup,
} from "../status/look-for-broken-setup";
import type { Check, KeptBroken, Part, SetupRead } from "./broken-setup";
import {
  debouncedRedCards,
  keptAfter,
  readBroken,
  recordRedCards,
  RED_CARD_DEBOUNCE_MS,
} from "./broken-setup";

const NOW = Date.parse("2026-12-23T09:00:00.000Z");
const WORKS: SetupRead = {
  access: "works",
  ai: { check: "works", isSignedOut: false, name: "Claude" },
  backup: { check: "works" },
  google: "works",
  now: NOW,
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
  voice: check,
  watcher: check,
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

/** Looks every 5 minutes from `from` to `to`, minutes after `NOW`. */
const looks = async (
  over: Partial<SetupRead>,
  from: number,
  to: number,
  host: { isTaken?: boolean; pushed: string[]; worked?: Part[] }
) => {
  for (let m = from; m <= to; m += 5) {
    await lookForBrokenSetup({
      at,
      isPaired: () => true,
      now: () => new Date(NOW + m * MIN),
      push: (ref) => {
        host.pushed.push(ref);
        return Promise.resolve(host.isTaken ?? true);
      },
      read: () => Promise.resolve({ ...WORKS, ...over, now: NOW + m * MIN }),
      readWorked: () => Promise.resolve(host.worked ?? []),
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
      now: () => new Date(NOW + 20 * MIN),
      push: () => Promise.resolve(true),
      read: () => Promise.reject(new Error("no answer")),
      readWorked: () => Promise.resolve([]),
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

test("turned-off-setup: a source he switched off is named, so the line leaves without saying it works again", () => {
  const { sources } = readSettings();
  setSettings({ sources: ["whatsapp"] });
  try {
    const off = turnedOffSetupOf();
    expect(off).toContain("fix:signed-out/telegram");
    expect(off).toContain("fix:broken/source/telegram");
    expect(off).toContain("fix:broken/voice");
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

  // Confirmed nightly red card for the same bridge does not duplicate in readBroken.
  const redAt = join(dir, "red-bridge-dedup.json");
  const waRed = {
    group: "sources" as const,
    headline: "WhatsApp bridge stopped answering",
    id: "whatsapp",
    name: "WhatsApp",
    tone: "bad" as const,
    word: "stopped",
  };
  recordRedCards([waRed], NOW, redAt, 0);
  expect(readBroken(at, redAt).map((b) => b.ref)).toEqual([
    "fix:broken/source/whatsapp",
  ]);
  rmSync(redAt, { force: true });

  // Recovers when the bridge comes back up.
  await looks({}, 25, 25, { pushed });
  expect(readBroken(at)).toEqual([]);
});

test("debouncedRedCards suppresses single-tick transient bursts and surfaces sustained broken sources in-app (#2269)", () => {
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
  // Single sighting must NOT surface in readBroken even after RED_CARD_DEBOUNCE_MS has elapsed.
  expect(readBroken(join(dir, "empty-broken.json"), redAt)).toEqual([]);
  // Next tick after debounce: notes recovered (pruned), gmail stayed broken (confirmed + surfaced in-app).
  const t1 = t0 + RED_CARD_DEBOUNCE_MS + 1000;
  const confirmed = recordRedCards([gmailRed], t1, redAt);
  expect(confirmed.map((c) => c.id)).toEqual(["gmail"]);
  const shown = readBroken(join(dir, "empty-broken.json"), redAt);
  expect(shown).toEqual([
    {
      line: "gog failed: unknown flag -i",
      ref: "fix:broken/source/gmail",
      title: "Gmail unreadable",
    },
  ]);
  // Recovery clears both debounce state and in-app card.
  expect(recordRedCards([], t1 + 60_000, redAt)).toEqual([]);
  expect(readBroken(join(dir, "empty-broken.json"), redAt)).toEqual([]);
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
