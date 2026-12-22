import { afterAll, expect, test } from "bun:test";

import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";
import { z } from "zod";

import { SETUP_CATALOG } from "../../wire/settings/mac-step-catalog";
import type { OwnerVoiceNoticeId } from "../../wire/settings/teach-voice-words";
import { OWNER_VOICE_REASONS } from "../../wire/settings/teach-voice-words";
import { setupPageUrlOf } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { serveSetup } from "./setup-server";

// The voice step in headless Chrome over a made-up Life: every state it shows, what it asks for and when it stops.

const Asked = z.object({ args: z.array(z.string()) });
const WORDS = SETUP_CATALOG.teachVoice;
const NOTICE_IDS: readonly OwnerVoiceNoticeId[] = [
  ...OWNER_VOICE_REASONS,
  "down",
  "downloading",
  "failed",
  "not_set_up",
  "nothing",
  "off",
  "unread",
];
const JOB = "00000000-0000-4000-8000-000000000001";
const turnOf = (turnIndex: number, text = WORDS.sentence) => ({
  end: 11,
  jobId: JOB,
  start: 1.5,
  text,
  turnIndex,
});
/** Two seconds of a quiet tone as the voice server sends it: 16 kHz mono 16-bit WAV. */
const toneWav = () => {
  const samples = 32_000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    wav.writeInt16LE(Math.round(Math.sin(i / 12) * 2000), 44 + i * 2);
  }
  return wav.toString("base64");
};

const setup = serveSetup(
  () => Promise.resolve({ code: 0 }),
  undefined,
  createSetupReporter({
    isFinished: () => true,
    read: () => undefined,
    send: () => undefined,
    write: () => undefined,
  })
);
const browser: Browser | null = await chromium
  .launch({
    args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"],
    channel: "chrome",
    headless: true,
  })
  .catch((error: unknown) => {
    // Hosted CI has Chrome: a page nobody opened there would pass unseen.
    if (process.env.GITHUB_ACTIONS === "true") {
      throw error;
    }
    return null;
  });
afterAll(async () => {
  await browser?.close();
  setup.close();
}, 30_000);

const captureOf = async (page: Page, name: string) => {
  const dir = process.env.LIFE_CAPTURE_SETUP_DIR ?? "";
  if (dir === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: `${dir}/windows-voice-${name}-${colorScheme}.png`,
    });
  }
};

/** What the made-up Life answers now. */
const lifeOf = () => ({
  app: {
    backupKeyUnsaved: false,
    phonePaired: true,
    started: true,
    transcriptionStatus: "done",
  },
  clip: { code: 0, out: { wav: toneWav() } as object },
  confirm: { code: 0, out: { reason: null, state: "added" } as object },
  isKnown: false,
  turnsCode: 0,
  turns: {
    candidates: [] as ReturnType<typeof turnOf>[],
    checking: 0,
    isKeptHere: true as boolean | undefined,
    notice: null as { id: OwnerVoiceNoticeId; line?: string } | null,
    state: "needed",
    unavailable: [],
  },
});

async function open(browserNow: Browser, step: string, life = lifeOf()) {
  const page = await browserNow.newPage({
    viewport: { height: 760, width: 980 },
  });
  page.setDefaultTimeout(10_000);
  const asked: string[][] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/app", (route) => route.fulfill({ json: life.app }));
  await page.route("**/settings", (route) => route.fulfill({ json: {} }));
  await page.route("**/integrations", (route) => route.fulfill({ json: [] }));
  await page.route("**/run", async (route) => {
    const { args } = Asked.parse(route.request().postDataJSON());
    let answer: { code: number; out: object } = { code: 0, out: {} };
    if (args[0] === "voice") {
      asked.push(args.slice(1));
      answer =
        {
          "owner-clip": life.clip,
          "owner-confirm": life.confirm,
          "owner-state": {
            code: 0,
            out: { isKnown: life.isKnown, state: "needed" },
          },
          "owner-turns": {
            code: life.turnsCode,
            out: life.turnsCode === 0 ? life.turns : {},
          },
        }[args[1] ?? ""] ?? answer;
    }
    if (args[1] === "unsaved-key") {
      await route.fulfill({ body: "MADE-UP-KEY\nexit: 0" });
      return;
    }
    await route.fulfill({
      body: `${JSON.stringify(answer.out, undefined, 2)}\nexit: ${answer.code}`,
    });
  });
  await page.goto(setupPageUrlOf(setup.url, step));
  const title = (words: string) =>
    page.locator("h2.q", { hasText: words }).waitFor();
  const press = (name: string) =>
    page.getByRole("button", { exact: true, name }).click();
  const count = (verb: string) => asked.filter(([v]) => v === verb).length;
  return { asked, count, errors, life, page, press, title };
}

const inChrome = (name: string, run: (b: Browser) => Promise<void>) =>
  test.skipIf(browser === null)(
    name,
    async () => {
      expect.hasAssertions();
      if (browser) {
        await run(browser);
      }
    },
    60_000
  );

inChrome(
  "teach-voice-windows: he reads, plays what Life heard, says it is him and Life knows his voice",
  async (b) => {
    const { asked, errors, life, page, press, title } = await open(b, "voice");
    await title(WORDS.listen.title);
    await page.getByText(WORDS.sentence).waitFor();
    await page
      .getByText(
        "It can take a minute to reach this PC. Your voice stays on it."
      )
      .waitFor();
    expect(await page.locator("#go").isVisible()).toBe(false);
    expect(await page.locator("#back").isVisible()).toBe(true);
    await captureOf(page, "1-listen");

    // The clip really plays in Chromium: the page's own Audio reaches its end.
    await page.evaluate(() => {
      globalThis.Audio = class extends Audio {
        constructor(source?: string) {
          super(source);
          this.addEventListener("ended", () => {
            document.title = `played ${this.duration}`;
          });
        }
      };
    });
    life.turns.candidates = [turnOf(3)];
    await title(WORDS.confirm.title);
    const [first] = asked;
    expect(first?.[0]).toBe("owner-turns");
    expect(Number.isNaN(Date.parse(first?.[1] ?? ""))).toBe(false);
    expect(asked.at(-1)).toEqual(["owner-clip", JOB, "3"]);
    await captureOf(page, "2-confirm");

    // His yes is on a clip he played (`acts-and-sends.md`).
    expect(await page.locator("#go").isDisabled()).toBe(true);
    await page.getByRole("button", { name: WORDS.confirm.play }).click();
    await page.waitForFunction(() => document.title === "played 2", null, {
      timeout: 30_000,
    });

    await press(WORDS.confirm.yes);
    await title(WORDS.known.title);
    expect(JSON.parse(asked.at(-1)?.[1] ?? "")).toEqual({
      end: 11,
      jobId: JOB,
      start: 1.5,
      turnIndex: 3,
    });
    await page.getByText("Saved on this PC").waitFor();
    expect(await page.locator("#skip").isVisible()).toBe(false);
    await captureOf(page, "4-known");
    await press(WORDS.known.answer);
    await title("You’re connected");
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "teach-voice-stays-here: with audio sent to the cloud, or the choice unread, the page never says his voice stays here",
  async (b) => {
    for (const isKeptHere of [false, undefined]) {
      const life = lifeOf();
      life.turns.isKeptHere = isKeptHere;
      const { count, page } = await open(b, "voice", life);
      await page
        .getByText("It can take a minute to reach this PC.", { exact: true })
        .waitFor();
      await page.waitForTimeout(3500);
      expect(count("owner-turns")).toBeGreaterThan(0);
      expect(await page.getByText(WORDS.listen.privacy).count()).toBe(0);
      await captureOf(page, "1-listen-cloud");
      await page.close();
    }
  }
);

inChrome(
  "teach-voice-not-me: Not me and Back save nothing, offer the next turn, and never that one again",
  async (b) => {
    const life = lifeOf();
    life.turns.candidates = [turnOf(2, "The second one."), turnOf(1, "First.")];
    const { count, page, press, title } = await open(b, "voice", life);
    await page.getByText("The second one.").waitFor();
    await press(WORDS.confirm.no);
    await page.getByText("First.").waitFor();
    await page.locator("#back").click();
    await title(WORDS.listen.title);
    const before = count("owner-turns");
    await page.waitForTimeout(3500);
    expect(count("owner-turns")).toBeGreaterThan(before);
    expect(await page.locator("h2.q").innerText()).toBe(WORDS.listen.title);
    expect(count("owner-confirm")).toBe(0);
    await page.close();
  }
);

inChrome(
  "teach-voice-refused: a refused yes says why and listens again; one that failed stays, to be tried again",
  async (b) => {
    const life = lifeOf();
    life.turns.candidates = [turnOf(1)];
    life.confirm = { code: 2, out: {} };
    const { page, press, title } = await open(b, "voice", life);
    await title(WORDS.confirm.title);
    await press(WORDS.confirm.play);
    await press(WORDS.confirm.yes);
    await page.getByText(WORDS.notSaved).waitFor();
    await captureOf(page, "2-not-saved");
    life.confirm = { code: 0, out: { reason: "overlap", state: "refused" } };
    await press(WORDS.confirm.yes);
    await title(WORDS.notices.overlap.title);
    await page.waitForTimeout(3500);
    expect(await page.locator("h2.q").innerText()).toBe(
      WORDS.notices.overlap.title
    );
    await page.close();
  }
);

inChrome(
  "teach-voice-clip-unplayable: a clip that can't be played can't be answered for, and isn't offered again",
  async (b) => {
    const life = lifeOf();
    life.turns.candidates = [turnOf(1)];
    life.clip.out = { wav: "bm90IGF1ZGlv" };
    const { count, page, press, title } = await open(b, "voice", life);
    await title(WORDS.confirm.title);
    await press(WORDS.confirm.play);
    await title(WORDS.notices.no_audio.title);
    await page.waitForTimeout(3500);
    expect(await page.locator("h2.q").innerText()).toBe(
      WORDS.notices.no_audio.title
    );
    expect([count("owner-clip"), count("owner-confirm")]).toEqual([1, 0]);
    await page.close();
  }
);

inChrome(
  "teach-voice-unread-is-not-down: a read that fails says it is tried again, and the next good one goes on",
  async (b) => {
    const life = lifeOf();
    life.turnsCode = 2;
    const { page, title } = await open(b, "voice", life);
    await title(WORDS.notices.unread.title);
    life.turnsCode = 0;
    await title(WORDS.listen.title);
    await page.close();
  }
);

inChrome(
  "every notice shows its words, listening ones the sentence too, and only those voice setup mends have an answer",
  async (b) => {
    const life = lifeOf();
    expect(new Set<string>(NOTICE_IDS)).toEqual(
      new Set(Object.keys(WORDS.notices))
    );
    const { errors, page, press, title } = await open(b, "voice", life);
    for (const id of NOTICE_IDS) {
      const notice = WORDS.notices[id];
      const line = "Downloading, 40%.";
      life.turns.notice = { id, line };
      await page
        .locator("p.lead", { hasText: notice.lead.replace("{line}", line) })
        .waitFor();
      await title(notice.title);
      expect(await page.getByText(WORDS.sentence).isVisible()).toBe(
        notice.isListening
      );
      expect(await page.locator("#go").isVisible()).toBe(
        notice.button !== undefined
      );
      await captureOf(page, `3-${id}`);
    }
    life.turns.notice = { id: "not_set_up" };
    await title(WORDS.notices.not_set_up.title);
    await press(WORDS.notices.not_set_up.button ?? "");
    await page
      .locator("h2.q", { hasText: "Teach" })
      .waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  }
);

inChrome(
  "teach-voice-polling: nothing is asked while the page is hidden or once the step is left",
  async (b) => {
    const { count, page, press, title } = await open(b, "voice");
    await title(WORDS.listen.title);
    const hide = (isHidden: boolean) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: hidden,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, isHidden);
    await hide(true);
    await page.waitForTimeout(300);
    const hidden = count("owner-turns");
    await page.waitForTimeout(3500);
    expect(count("owner-turns")).toBe(hidden);
    await hide(false);
    await page.waitForTimeout(500);
    expect(count("owner-turns")).toBe(hidden + 1);
    await press(WORDS.listen.skip);
    await title("You’re connected");
    const left = count("owner-turns");
    await page.waitForTimeout(3500);
    expect(count("owner-turns")).toBe(left);
    await page.close();
  }
);

inChrome(
  "teach-voice-offered: once the phone pairs, only to an owner whose voice Life doesn't know and once voice is set up",
  async (b) => {
    for (const [isKnown, transcriptionStatus, shown] of [
      [false, "done", WORDS.listen.title],
      [true, "done", "You’re connected"],
      [false, "todo", "You’re connected"],
    ] as const) {
      const life = lifeOf();
      Object.assign(life.app, { phonePaired: false, transcriptionStatus });
      life.isKnown = isKnown;
      const { count, page, title } = await open(b, "pair", life);
      await page.locator("h2.q").waitFor();
      await page.waitForTimeout(500);
      life.app.phonePaired = true;
      await title(shown);
      expect(count("owner-state")).toBe(transcriptionStatus === "done" ? 1 : 0);
      await page.close();
    }
  }
);

inChrome(
  "opened from the tray before Life is set up, setup itself goes on",
  async (b) => {
    const life = lifeOf();
    Object.assign(life.app, {
      phonePaired: false,
      started: false,
      transcriptionStatus: "",
    });
    const { count, page, title } = await open(b, "voice", life);
    await title("Welcome to Life");
    // The page reads whether Life is set up after its first draw: one ask at most, then none.
    const before = count("owner-turns");
    await page.waitForTimeout(3500);
    expect(count("owner-turns")).toBe(before);
    expect(before).toBeLessThan(2);
    await page.close();
  }
);

inChrome(
  "teach-voice-unsaved-key: a backup key he hasn't saved comes before the voice step, from the tray and after pairing",
  async (b) => {
    const life = lifeOf();
    life.app.backupKeyUnsaved = true;
    const tray = await open(b, "voice", life);
    await tray.page.getByText("MADE-UP-KEY").waitFor();
    const before = tray.count("owner-turns");
    await tray.page.waitForTimeout(3500);
    expect(tray.count("owner-turns")).toBe(before);
    // Saved, also after a reload: the page he had opened comes back.
    await tray.page.reload();
    await tray.page.getByText("MADE-UP-KEY").waitFor();
    life.app.backupKeyUnsaved = false;
    await tray.press("I saved it");
    await tray.title(WORDS.listen.title);
    life.app.backupKeyUnsaved = true;
    await tray.page.close();

    life.app.phonePaired = false;
    const pairing = await open(b, "pair", life);
    await pairing.page.waitForTimeout(3500);
    life.app.phonePaired = true;
    await pairing.page.getByText("MADE-UP-KEY").waitFor();
    expect(pairing.count("owner-state")).toBe(0);
    expect(pairing.count("owner-turns")).toBe(0);
    await pairing.page.close();
  }
);
