import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { WINDOWS } from "../../../core/platform";
import { settings, setSettings } from "../../../core/settings";
import type {
  TestBrowser as Browser,
  TestLocator as Locator,
  TestPage as Page,
} from "../../../test-data/test-browser";
import { launchTestBrowser } from "../../../test-data/test-browser";
import type { OverviewAction } from "../../../wire/overview";
import {
  ActivityPage,
  ActivityText,
  ImportPreview,
  Overview,
} from "../../../wire/overview";
import { localKey } from "../../connector/local-key";
import type { SetupRunner } from "../../platform/host-platform-contract";
import { createSetupReporter } from "../../setup/setup-reporting";
import { serveSetup } from "../../windows/setup-server";
import { endNoticeFor } from "./overview-draw.js";
import { noticeNowOf } from "./overview-view.js";

// Shared computer overview over a made-up host: every answer of `fixtures/overview/` drawn, each of a node's words
// looked for in that node's own part, every button's effect, an export's way in and out, and words that try to be
// markup. The page's own half needs Chrome and is skipped without one.

const FIXTURES = join(import.meta.dir, "../../../../../../fixtures/overview");
const read = (name: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf-8"));
const STATES = [
  "all-good",
  "backup-stopped",
  "everything",
  "new",
  "source-stopped",
] as const;
const stateOf = (name: (typeof STATES)[number]) => Overview.parse(read(name));
const activityPage = ActivityPage.parse(read("activity"));
const activityText = ActivityText.parse(read("activity-text"));
const previews = ImportPreview.array().parse(read("import-previews"));

const nullable = <T>(value: T): T | null => value;

const sampleSettings = () => ({
  sections: [
    { id: "general", title: "General" },
    { id: "ai", title: "AI" },
    { id: "developer", title: "Developer tools" },
  ],
  settings: [
    {
      caption: "Check for updates automatically.",
      control: { kind: "switch" },
      default: true,
      info: {
        default: "On",
        effect: "Life checks for updates in the background.",
        title: "Automatic updates",
        what: "Checks for new Life versions.",
      },
      isChanged: false,
      key: "updates.auto",
      label: "Automatic updates",
      rules: [],
      section: "general",
      value: true,
    },
    {
      caption: "How fast OpenRouter routes model calls.",
      choices: [
        { label: "Balanced", value: "balanced" },
        { label: "Fast", value: "fast" },
      ],
      control: { kind: "pills" },
      default: "balanced",
      info: {
        default: "Balanced",
        effect: "Chooses faster endpoints when available.",
        title: "Speed routing",
        what: "Controls OpenRouter endpoint speed.",
      },
      isChanged: true,
      key: "openrouter.speed",
      label: "Speed routing",
      rules: [],
      section: "ai",
      value: "fast",
    },
    {
      caption: "Pause model calls at a monthly limit.",
      control: { kind: "number" },
      default: null,
      info: {
        default: "Not set",
        effect: "Stops model calls once reached.",
        title: "Monthly spending cap",
        what: "Caps monthly spend.",
      },
      isChanged: true,
      key: "ai.monthlyCap",
      label: "Monthly spending cap",
      rules: ["disable"],
      section: "ai",
      unit: { isBefore: true, word: "$" },
      value: nullable(25),
    },
    {
      caption: "Send diagnostic logs.",
      control: { kind: "switch" },
      default: false,
      info: {
        default: "Off",
        effect: "Includes extra diagnostic info.",
        title: "Diagnostic logs",
        what: "Developer diagnostic logging.",
      },
      isChanged: false,
      key: "reporting.diagnostics",
      label: "Diagnostic logs",
      rules: ["developer"],
      section: "developer",
      value: false,
    },
    {
      control: { kind: "switch" },
      default: false,
      isChanged: false,
      key: "phone.appearance",
      label: "Phone theme",
      rules: [],
      section: "general",
      value: false,
    },
    {
      control: { kind: "switch" },
      default: false,
      isChanged: false,
      key: "host.unlockFromPhone",
      label: "Unlock from iPhone",
      rules: [],
      section: "general",
      value: false,
    },
  ],
});

const dir = mkdtempSync(join(tmpdir(), "life-export-uploads-"));
/** The made-up host: what it answers, and what was asked of it. */
const host = {
  asked: [] as string[],
  isKeyUnsaved: false,
  /** What an answer waits for. */
  held: Promise.resolve(),
  lines: activityPage as unknown,
  opened: [] as string[],
  overview: stateOf("all-good") as Overview | undefined,
  preview: previews[0],
  ran: [] as string[][],
  restarted: [] as string[],
  run: undefined as SetupRunner | undefined,
  /** What Life read on this made-up PC's screen. */
  today: undefined as object | undefined,
  settingsMutations: 0,
  settingsView: sampleSettings() as
    | ReturnType<typeof sampleSettings>
    | undefined,
  settingsWrites: [] as {
    changes: { key: string; value: unknown }[];
    confirmed?: boolean;
  }[],
  text: activityText as ActivityText | undefined,
};
const fresh = { ...host };
afterEach(() => {
  Object.assign(host, fresh, {
    asked: [],
    opened: [],
    ran: [],
    restarted: [],
    settingsMutations: 0,
    settingsView: sampleSettings(),
    settingsWrites: [],
  });
});

const setup = serveSetup(
  async (args, input, onLine, signal) => {
    host.ran.push(args);
    if (host.run) {
      return await host.run(args, input, onLine, signal);
    }
    if (args[1] === "today") {
      // The command prints its answer over several lines.
      for (const line of JSON.stringify(host.today ?? {}, null, 2).split(
        "\n"
      )) {
        onLine(line);
      }
      return { code: host.today ? 0 : 1 };
    }
    if (args.includes("--dry")) {
      onLine(JSON.stringify(host.preview));
    }
    return { code: 0 };
  },
  () => {
    host.settingsMutations += 1;
  },
  createSetupReporter({
    isFinished: () => true,
    read: () => undefined,
    send: () => undefined,
    write: () => undefined,
  }),
  () => true,
  {
    isKeyUnsaved: () => host.isKeyUnsaved,
    open: (url) => {
      host.opened.push(url);
      return Promise.resolve(true);
    },
    read: async (path, init) => {
      host.asked.push(path);
      await host.held;
      const { pathname, searchParams } = new URL(path, "http://host");
      if (pathname === "/status/settings") {
        if (!host.settingsView) {
          throw new Error("no gateway");
        }
        if (init?.method === "POST") {
          const payload = z
            .object({
              changes: z.array(
                z.object({
                  key: z.string(),
                  value: z.union([
                    z.string(),
                    z.number(),
                    z.boolean(),
                    z.null(),
                  ]),
                })
              ),
              confirmed: z.boolean().optional(),
            })
            .parse(
              JSON.parse(typeof init.body === "string" ? init.body : "{}")
            );
          host.settingsWrites.push(payload);
          for (const change of payload.changes) {
            const row = host.settingsView.settings.find(
              (s) => s.key === change.key
            );
            if (row) {
              row.value = change.value ?? row.default;
              row.isChanged =
                JSON.stringify(row.value) !== JSON.stringify(row.default);
            }
          }
          return Response.json({ ok: true, results: payload.changes });
        }
        return Response.json(host.settingsView);
      }
      if (pathname === "/status/overview") {
        if (!host.overview) {
          throw new Error("no gateway");
        }
        return Response.json(host.overview);
      }
      if (pathname === "/status/overview/words") {
        return host.text
          ? Response.json({
              ...host.text,
              ...(searchParams.has("from") && {
                more: null,
                text: "18:50 You: See you there",
              }),
            })
          : new Response("nothing", { status: 404 });
      }
      return Response.json(host.lines);
    },
    retry: (part) => {
      host.restarted.push(part);
      return Promise.resolve(part !== "chat-sync");
    },
    uploads: { dir, most: 2000 },
  }
);
const origin = new URL(setup.url).origin;
const authorization = `Bearer ${localKey()}`;
const browser: Browser | null = await launchTestBrowser();
afterAll(async () => {
  await browser?.close();
  setup.close();
  await rm(dir, { force: true, recursive: true });
  // Chrome can take over ten seconds to end on a busy Mac.
}, 40_000);

const post = (path: string, body: BodyInit, headers = {}) =>
  fetch(`${origin}${path}`, {
    body,
    headers: { authorization, origin, ...headers },
    method: "POST",
  });
const press = async (
  does: OverviewAction | object,
  asked = ""
): Promise<unknown> => {
  const answer = await post(`/overview/press${asked}`, JSON.stringify(does));
  return answer.ok ? await answer.json() : answer.status;
};
const NOT_HERE = { why: "Life can’t do this on Windows." };

test("the page runs its own files alone, and everything but its files wants the key", async () => {
  const page = await fetch(`${origin}/overview`);
  const policy = page.headers.get("content-security-policy") ?? "";
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("script-src 'self';");
  expect(policy).toContain("require-trusted-types-for 'script'");
  expect(policy).not.toContain("unsafe");
  expect(await page.text()).not.toMatch(/<script>|style=|onclick|https?:/);

  for (const path of [
    "/status/overview",
    "/status/overview/activity",
    "/status/overview/words?id=x",
    "/status/settings",
    "/overview/key-unsaved",
  ]) {
    expect((await fetch(`${origin}${path}`)).status).toBe(401);
  }
  expect(
    (
      await fetch(`${origin}/status/settings`, {
        body: JSON.stringify({
          changes: [{ key: "updates.auto", value: false }],
        }),
        headers: { authorization, origin: "http://evil.example" },
        method: "POST",
      })
    ).status
  ).toBe(403);
  // Nothing else of the gateway's is passed on.
  expect(
    (
      await fetch(`${origin}/status/integrations`, {
        headers: { authorization },
      })
    ).status
  ).toBe(404);
  for (const path of ["press", "export?source=chatgpt", "import"]) {
    const url = `${origin}/overview/${path}`;
    expect((await fetch(url, { method: "POST" })).status).toBe(403);
    expect(
      (await fetch(url, { headers: { origin }, method: "POST" })).status
    ).toBe(401);
    expect(
      (
        await fetch(url, {
          headers: { authorization, origin: "http://evil.example" },
          method: "POST",
        })
      ).status
    ).toBe(403);
  }
  expect(host.ran).toEqual([]);
});

test("a request that holds more than 1 MiB is refused before it is read, told its size or not", async () => {
  const body = "x".repeat(1024 * 1024 + 1);
  for (const path of [
    "/run",
    "/event",
    "/overview/press",
    "/overview/import",
    "/status/settings",
  ]) {
    expect((await post(path, body)).status).toBe(413);
    expect(
      (await fetch(`${origin}${path}`, { body, method: "POST" })).status
    ).toBe(403);
    expect(
      (
        await fetch(`${origin}${path}`, {
          body,
          headers: { origin },
          method: "POST",
        })
      ).status
    ).toBe(401);
  }
  // Sent in pieces, with no size: never run either.
  const pieces = await post("/run", new Blob([body]).stream());
  expect(pieces.ok).toBe(false);
  expect(host.ran).toEqual([]);
});

test("Windows Overview receives only the current diagnostics period with its authenticated read", async () => {
  const prior = settings().reporting;
  const url = `${origin}/status/overview`;
  const header = "Life-Diagnostics-Since";
  const read = async () =>
    (await fetch(url, { headers: { authorization } })).headers.get(header);
  try {
    setSettings({ reporting: { diagnostics: false } });
    expect(await read()).toBeNull();
    setSettings({
      reporting: {
        diagnostics: ["00000000-0000-4000-8000-000000000001", 1234],
      },
    });
    expect((await fetch(url)).headers.get(header)).toBeNull();
    expect(await read()).toBe("1234");
    setSettings({ reporting: { diagnostics: false } });
    expect(await read()).toBeNull();
  } finally {
    setSettings({ reporting: prior ?? null });
  }
});

test("a read passes on as it is, as JSON, and a host that doesn't answer is a 503", async () => {
  const ask = (path: string) =>
    fetch(`${origin}${path}`, { headers: { authorization } });
  expect(await (await ask("/status/overview")).json()).toEqual(host.overview);
  await ask("/status/overview/activity?layer=full&cursor=a%26b");
  expect(host.asked.at(-1)).toBe(
    "/status/overview/activity?layer=full&cursor=a%26b"
  );
  host.text = undefined;
  const gone = await ask("/status/overview/words?id=unit_made_up_1");
  expect(gone.status).toBe(404);
  expect(gone.headers.get("content-type")).toBe("application/json");
  host.overview = undefined;
  expect((await ask("/status/overview")).status).toBe(503);
});

test("every action does what Windows already has for it, and refuses the rest in words", async () => {
  expect(await press({ kind: "page", page: "backup" })).toEqual({
    page: "backup",
  });
  for (const does of [
    { kind: "older_chats" },
    { kind: "page", page: "messaging" },
    { account: null, kind: "sign_in", with: "whatsapp" },
    { account: null, kind: "sign_in", with: "linkedin" },
  ]) {
    expect(await press(does)).toEqual({ page: "messaging" });
  }
  expect(
    await press({ account: null, kind: "sign_in", with: "google" })
  ).toEqual({ page: "sources" });
  expect(host.ran).toEqual([]);

  // Google's own page opens from here, and only an https one.
  host.run = (_args, _input, onLine) => {
    onLine("open: file:///c:/windows");
    onLine("open: https://accounts.google.com/x");
    return Promise.resolve({ code: 0 });
  };
  expect(
    await press({
      account: "nadia@example.com",
      kind: "sign_in",
      with: "google",
    })
  ).toEqual({});
  expect(host.ran).toEqual([["connect-google", "nadia@example.com"]]);
  expect(host.opened).toEqual(["https://accounts.google.com/x"]);
  // An address is never a flag of the command.
  expect(
    await press({ account: "--all@x", kind: "sign_in", with: "google" })
  ).toEqual({ why: "This isn’t an email address." });
  expect(host.ran).toHaveLength(1);

  host.run = undefined;
  expect(await press({ integration: "source:gmail", kind: "turn_on" })).toEqual(
    {}
  );
  expect(host.ran.at(-1)).toEqual([
    "settings",
    "set",
    "sources",
    JSON.stringify([...new Set([...settings().sources, "gmail"])]),
    "--setup",
  ]);
  expect(await press({ kind: "continue_import", source: "chatgpt" })).toEqual(
    {}
  );
  expect(host.ran.at(-1)).toEqual(["import", "--continue", "chatgpt"]);

  expect(await press({ kind: "retry", part: "voice run server" })).toEqual({});
  expect(host.restarted).toEqual(["voice run server"]);
  expect(await press({ kind: "retry", part: "chat-sync" })).toEqual({
    why: "Life couldn’t start this again.",
  });

  // A network switched off is turned on again as on a Mac.
  // Elsewhere, the tests read the Mac's WhatsApp source.
  for (const network of ["telegram", ...(WINDOWS ? ["whatsapp"] : [])]) {
    const integration = `network:${network}`;
    expect(await press({ integration, kind: "turn_on" })).toEqual({});
    const [, set, name, sources = "[]"] = host.ran.at(-1) ?? [];
    expect([set, name]).toEqual(["set", "sources"]);
    expect(JSON.parse(sources)).toContain(network);
  }

  // A choice goes by the host's own names; the yes to its question only when the page had one.
  const choice = { choice: "off", control: "updates", kind: "choose" };
  expect(await press(choice)).toEqual({});
  expect(host.ran.at(-1)).toEqual(["settings", "choose", "updates", "off"]);
  expect(await press(choice, "?confirmed")).toEqual({});
  expect(host.ran.at(-1)?.at(-1)).toBe("--confirmed");
  host.run = () =>
    Promise.resolve({ code: 2, error: "Not done: Life doesn’t have this." });
  expect(await press(choice)).toEqual({ why: "Life doesn’t have this." });
  host.run = undefined;

  const ran = host.ran.length;
  for (const does of [
    { kind: "permission", permission: "full_disk_access" },
    { kind: "permission", permission: "screen_recording" },
    { kind: "import_recordings" },
    { integration: "source:notes", kind: "turn_on" },
  ]) {
    expect(await press(does)).toEqual(NOT_HERE);
  }
  expect(await press({ kind: "run", args: ["uninstall"] })).toBe(400);
  expect(host.ran).toHaveLength(ran);

  host.run = () => Promise.resolve({ code: 1, error: "Google said no." });
  expect(
    await press({
      account: "nadia@example.com",
      kind: "sign_in",
      with: "google",
    })
  ).toEqual({ why: "Google said no." });
});

/** The export files on disk now. */
const files = () => (existsSync(dir) ? readdirSync(dir) : []);
const upload = async (body: BodyInit, source = "chatgpt"): Promise<unknown> => {
  const answer = await post(`/overview/export?source=${source}`, body);
  return answer.ok ? await answer.json() : answer.status;
};

const Waiting = z.object({ id: z.string(), preview: z.unknown() });

test("an export waits under Life's own name until Import, and goes once it is imported", async () => {
  const { id, preview } = Waiting.parse(await upload("made up"));
  expect(preview).toEqual(previews[0]);
  const [name = ""] = files();
  expect(files()).toHaveLength(1);
  expect(name).toMatch(/^export-[0-9a-f]{24}\.zip$/);
  const path = join(dir, name);
  expect(host.ran).toEqual([["import", path, "--source", "chatgpt", "--dry"]]);

  // A second look takes the first one's place.
  const again = Waiting.parse(await upload("made up too"));
  expect(files()).toHaveLength(1);
  const end = await post("/overview/import", JSON.stringify({ id }));
  expect(await end.json()).toMatchObject({ isRefused: true });

  let held = "";
  host.run = ([, from = ""]) => {
    held = readFileSync(from, "utf-8");
    return Promise.resolve({ code: 0 });
  };
  const done = await post("/overview/import", JSON.stringify({ id: again.id }));
  expect(await done.json()).toEqual({});
  expect(held).toBe("made up too");
  expect(host.ran.at(-1)).not.toContain("--dry");
  expect(files()).toEqual([]);
});

test("an export that is refused, too large, unreadable or broken off leaves nothing behind", async () => {
  host.preview = previews[3];
  expect(await upload("a claude export")).toEqual({ preview: previews[3] });
  expect(files()).toEqual([]);

  host.preview = previews[0];
  const ran = host.ran.length;
  const large = {
    preview: { can: "not", refused: "This file is too large to be an export." },
  };
  expect(await upload("x".repeat(2001))).toEqual(large);
  // The same without a length to believe.
  let left = 3;
  expect(
    await upload(
      new ReadableStream({
        pull(controller) {
          left -= 1;
          controller.enqueue(new Uint8Array(1500));
          if (left === 0) {
            controller.close();
          }
        },
      })
    )
  ).toEqual(large);
  expect(host.ran).toHaveLength(ran);
  expect(files()).toEqual([]);

  const unreadable = {
    preview: {
      can: "not",
      refused: "Life couldn’t read this file. Try again.",
    },
  };
  host.run = () => Promise.resolve({ code: 1, error: "at line 3 of parse.ts" });
  expect(await upload("no zip")).toEqual(unreadable);
  host.run = (_args, _input, onLine) => {
    onLine("not json");
    return Promise.resolve({ code: 0 });
  };
  expect(await upload("no answer")).toEqual(unreadable);
  expect(files()).toEqual([]);
  expect(await upload("x", "--dry")).toBe(400);

  const stop = new AbortController();
  const broken = fetch(`${origin}/overview/export?source=chatgpt`, {
    body: new ReadableStream({
      async pull(controller) {
        controller.enqueue(new Uint8Array(100));
        await Bun.sleep(30);
      },
    }),
    headers: { authorization, origin },
    method: "POST",
    signal: stop.signal,
  }).catch(() => "broken off");
  await Bun.sleep(80);
  stop.abort();
  expect(await broken).toBe("broken off");
  for (let i = 0; i < 40 && files().length > 0; i += 1) {
    await Bun.sleep(25);
  }
  expect(files()).toEqual([]);
});

const captures = process.env.LIFE_CAPTURE_OVERVIEW_DIR;
/** Saves the page in light and dark when `LIFE_CAPTURE_OVERVIEW_DIR` names a folder. */
async function capture(page: Page, name: string) {
  if (captures === undefined || captures === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${captures}/${colorScheme}-${name}.png` });
  }
}

const errors: string[] = [];
/** The window, open on what the host answers now, with a quick poll. */
async function windowOf(size = { height: 818, width: 1100 }): Promise<Page> {
  if (!browser) {
    throw new Error("no browser");
  }
  errors.length = 0;
  const page = await browser.newPage({ viewport: size });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (line) => {
    if (line.type() === "error" && !line.text().includes("Failed to load")) {
      errors.push(line.text());
    }
  });
  await page.addInitScript(() => {
    const every = globalThis.setInterval;
    Object.assign(globalThis, {
      setInterval: (run: () => void) => every(run, 150),
    });
  });
  await page.goto(setup.url.replace("/#", "/overview#"));
  return page;
}
const drawn = async (page: Page) => {
  await page.locator(".node").first().waitFor();
  return page;
};
const nodeIn = (page: Page, id: string) => page.locator(`[data-node="${id}"]`);
const wordsOf = async (part: Locator) =>
  (await part.allInnerTexts()).map((t) => t.replaceAll(/\s+/g, " ").trim());

/** Every row on the map with its line, as drawn: read in the page at once. */
const rowsDrawn = () =>
  [...document.querySelectorAll<HTMLElement>(".node")].map((row) => {
    const partOf = (part: string) => row.querySelector(part)?.textContent;
    const { health, node: id = "" } = row.dataset;
    const flow = document.querySelector<SVGElement>(
      `[data-flow="${CSS.escape(id)}"]`
    );
    return {
      flow: flow?.dataset.health,
      health,
      id,
      line: partOf(".line"),
      name: partOf(".name"),
      spoken: row.getAttribute("aria-label"),
    };
  });
/** The open panel, part by part. */
const panelDrawn = () => {
  const all = (within: Element | null, part: string) =>
    within ? [...within.querySelectorAll<HTMLElement>(part)] : [];
  const panel = document.querySelector(".panel:not([hidden])");
  const words = (part: string) => all(panel, part).map((el) => el.textContent);
  return {
    about: words(".about"),
    accounts: all(panel, ".account").map((one) => ({
      level:
        one.querySelector("[role=meter]")?.getAttribute("aria-valuenow") ??
        null,
      words: all(one, ".pair > *").map((el) => el.textContent),
    })),
    action: words(".press button"),
    controls: all(panel, ".control").map((one) => {
      const menu = one.querySelector("select");
      return {
        detail: one.querySelector(".small span")?.textContent ?? "",
        fix: all(one, ".small button").map((el) => el.textContent),
        id: one.dataset.control,
        label: one.querySelector(".pair > span, .deeper")?.textContent,
        look: one.dataset.look,
        now:
          menu?.value ??
          one.querySelector("[aria-pressed=true]")?.textContent ??
          one.querySelector("[role=switch]")?.getAttribute("aria-checked") ??
          null,
        offered: menu
          ? [...menu.options].map((el) => el.textContent)
          : all(one, ".pair:not(.small) button:not(.deeper)").map(
              (el) => el.textContent
            ),
      };
    }),
    facts: all(panel, ".fact").map((one) => [
      one.querySelector("dt")?.textContent,
      one.querySelector("dd")?.textContent,
    ]),
    isBad: words(".status.bad").length === 1,
    name: words("h2").join("|"),
    privacy: words(".privacy p"),
    recent: all(panel, ".recent li").map((one) => [
      one.querySelector("span")?.textContent,
      one.querySelector("time")?.textContent,
      one.classList.contains("bad"),
    ]),
    recentTitle: words(".recent h3"),
    status: words(".status").join("|"),
  };
};

const inBrowser = test.skipIf(browser === null);

for (const name of STATES) {
  inBrowser(
    `${name}: each node says all of its own, in its own part`,
    async () => {
      const overview = stateOf(name);
      host.overview = overview;
      const page = await drawn(await windowOf());
      expect(await page.locator("h1:visible").innerText()).toBe(
        overview.headline
      );
      expect(await page.locator("header p:visible").innerText()).toBe(
        overview.detail
      );
      expect(page.url()).toBe(`${origin}/overview`);
      const nodes = [...overview.sources, ...overview.life];
      expect(await page.locator(".node").count()).toBe(nodes.length);
      expect(await nodeIn(page, "computer").getAttribute("aria-label")).toBe(
        `${overview.computer.name}. ${overview.computer.status}`
      );
      const needs = nodes.find((n) => n.id === overview.needsHim);
      expect(await wordsOf(page.locator(".first button"))).toEqual(
        needs?.action ? [needs.action.words] : []
      );
      await capture(page, name);

      expect(await page.evaluate(rowsDrawn)).toEqual(
        nodes.map((n) => ({
          flow: n.health,
          health: n.health,
          id: n.id,
          line: n.line,
          name: n.name,
          spoken: `${n.name}${n.line === "" ? "" : `, ${n.line}`}. ${n.status}`,
        }))
      );
      for (const node of [overview.computer, ...nodes]) {
        await nodeIn(page, node.id).focus();
        await page.keyboard.press("Enter");
        const isRecent = node.recentTitle !== null && node.recent.length > 0;
        expect(await page.evaluate(panelDrawn)).toEqual({
          about: node.about === "" ? [] : [node.about],
          accounts: node.accounts.map((one) => ({
            level:
              one.level === null ? null : String(Math.round(one.level * 100)),
            words: [one.name, one.left, one.use, one.words],
          })),
          action: node.action ? [node.action.words] : [],
          controls: node.controls.map((one) => {
            const now = one.choices.find((c) => c.id === one.now);
            const labels = one.choices.map((c) => c.label);
            return {
              detail: one.detail ?? "",
              fix: one.fix ? [one.fix.words] : [],
              id: one.id,
              label: one.label,
              look: one.look,
              now: {
                button: null,
                menu: one.now,
                pills: now?.label ?? null,
                switch: String(one.now === "on"),
              }[one.look],
              offered: one.look === "switch" ? [""] : labels,
            };
          }),
          facts: node.facts.map((fact) => [fact.label, fact.value]),
          isBad: node.health === "broken",
          name: node.name,
          privacy: node.privacy === null ? [] : [node.privacy],
          recent: isRecent
            ? node.recent.map((r) => [r.words, r.when, r.isFailure])
            : [],
          recentTitle: isRecent ? [node.recentTitle ?? ""] : [],
          status: node.status,
        });
        // Back where he was.
        await page.keyboard.press("Escape");
        expect(
          await page.evaluate(() => [
            document.querySelector(".panel")?.hasAttribute("hidden"),
            document.activeElement instanceof HTMLElement
              ? document.activeElement.dataset.node
              : null,
          ])
        ).toEqual([true, node.id]);
      }
      expect(errors).toEqual([]);
      await page.close();
    },
    60_000
  );
}

inBrowser(
  "a dot moves only when something arrived between two reads, and never with Reduce Motion",
  async () => {
    const before = stateOf("all-good");
    host.overview = before;
    const page = await drawn(await windowOf());
    await page.waitForTimeout(500);
    expect(await page.locator(".head").count()).toBe(0);
    const more = {
      ...before,
      sources: before.sources.map((n) =>
        n.id === "whatsapp"
          ? { ...n, arrived: n.arrived + 1, line: "65 messages" }
          : n
      ),
    };
    host.overview = more;
    // In, then on to Memory.
    await page.waitForFunction(
      () => document.querySelectorAll(".head").length === 2
    );
    await nodeIn(page, "whatsapp").getByText("65 messages").waitFor();
    await page.waitForFunction(() => !document.querySelector(".head"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    host.overview = before;
    await nodeIn(page, "whatsapp").getByText("64 messages").waitFor();
    host.overview = more;
    await nodeIn(page, "whatsapp").getByText("65 messages").waitFor();
    expect(await page.locator(".head").count()).toBe(0);
    await page.close();
  },
  20_000
);

inBrowser(
  "a button says what it is doing, then why it failed; a read in between takes nothing from him",
  async () => {
    host.overview = stateOf("source-stopped");
    let end: (said: { code: number; error?: string }) => void = () => undefined;
    host.run = () =>
      new Promise((done) => {
        end = done;
      });
    const page = await drawn(await windowOf());
    await page.locator(".first button").click();
    const panel = page.locator(".panel");
    await panel.getByText("Connecting…").waitFor();
    await expect
      .poll(() => host.ran.map(([command, ...rest]) => [command, rest.length]))
      .toEqual([["connect-google", 1]]);
    const asked = host.asked.length;
    await page.waitForTimeout(400);
    expect(host.asked.length).toBeGreaterThan(asked);
    expect(
      await panel.evaluate((el) => el.contains(document.activeElement))
    ).toBe(true);
    end({ code: 1, error: "Google said no." });
    await panel.getByText("Google said no.").waitFor();
    expect(await panel.locator(".status.bad").count()).toBe(1);
    await capture(page, "source-stopped-gmail");

    // Setup's own page, in the same tab, on its step.
    host.overview = stateOf("backup-stopped");
    await page.keyboard.press("Escape");
    await page.locator("h1", { hasText: "Backup stopped" }).waitFor();
    await nodeIn(page, "phone-app").click();
    await page.locator(".panel .press button").click();
    await page.waitForURL(`${origin}/`);
    expect(await page.evaluate(() => sessionStorage.getItem("step"))).toBe(
      "pair"
    );
    expect(errors).toEqual([]);
    await page.close();
  },
  30_000
);

inBrowser(
  "a control shows what is being saved, asks before what needs it, and goes back when refused",
  async () => {
    const before = stateOf("everything");
    host.overview = before;
    let end: (said: { code: number; error?: string }) => void = () => undefined;
    host.run = () =>
      new Promise((done) => {
        end = done;
      });
    const page = await drawn(await windowOf());
    const panel = page.locator(".panel");
    const dialog = page.locator("dialog");
    const saving = panel.getByText("Saving…");

    await nodeIn(page, "computer").click();
    await capture(page, "everything-computer");
    const login = panel.getByRole("switch", { name: "Open at login" });
    // One under the other, none over its neighbour.
    const tops = await panel.locator(".control").evaluateAll((all) =>
      all.map((el) => {
        const { bottom, top } = el.getBoundingClientRect();
        return { bottom, top };
      })
    );
    for (const [i, { top }] of tops.entries()) {
      expect(top).toBeGreaterThanOrEqual(tops[i - 1]?.bottom ?? 0);
    }
    await login.click();
    await saving.waitFor();
    // His choice, not the old one, and nothing else is pressed meanwhile.
    expect(await login.getAttribute("aria-checked")).toBe("false");
    expect(await login.isDisabled()).toBe(true);
    await expect
      .poll(() => host.ran)
      .toEqual([["settings", "choose", "login", "off"]]);
    const saved = structuredClone(before);
    for (const one of saved.computer.controls) {
      if (one.id === "login") {
        one.now = "off";
      }
    }
    host.overview = saved;
    end({ code: 0 });
    await saving.waitFor({ state: "detached" });
    expect(await login.getAttribute("aria-checked")).toBe("false");
    await page.keyboard.press("Escape");
    await nodeIn(page, "messenger").click();
    await capture(page, "everything-messenger");
    await page.keyboard.press("Escape");
    await nodeIn(page, "phone-app").click();
    await capture(page, "everything-phone-app");
    await page.keyboard.press("Escape");

    await nodeIn(page, "ai").click();
    await capture(page, "everything-ai");
    const limit = panel.getByRole("combobox", { name: "Monthly limit" });
    await limit.selectOption("none");
    await dialog.getByText("Remove the monthly limit?").waitFor();
    await capture(page, "everything-ai-asks");
    // Reads go on behind the question and take nothing from it.
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await panel.isVisible()).toBe(true);
    expect(await limit.inputValue()).toBe("25");
    expect(host.ran).toHaveLength(1);

    await limit.selectOption("none");
    await dialog.getByRole("button", { name: "Remove the limit" }).click();
    await saving.waitFor();
    await expect
      .poll(() => host.ran.at(-1))
      .toEqual(["settings", "choose", "limit", "none", "--confirmed"]);
    end({ code: 2, error: "Not done: Life couldn’t do that." });
    await panel.getByText("Life couldn’t do that.").waitFor();
    expect(await limit.inputValue()).toBe("25");
    expect(errors).toEqual([]);
    await page.close();
  },
  30_000
);

inBrowser(
  "an export is dropped, looked at, and read only once he chooses Import",
  async () => {
    const overview = stateOf("all-good");
    const chatgpt = overview.sources.find((n) => n.id === "chatgpt");
    if (!chatgpt) {
      throw new Error("no chatgpt");
    }
    chatgpt.action = {
      does: { kind: "import", source: "chatgpt" },
      words: "Import a new export",
    };
    host.overview = overview;
    const page = await drawn(await windowOf());
    await nodeIn(page, "chatgpt").click();
    const panel = page.locator(".panel");
    await panel.getByText("Import a new export").click();
    await panel.getByText("Drop your export here").waitFor();
    await capture(page, "import");
    const choose = () =>
      panel.locator("input").setInputFiles({
        buffer: Buffer.from("made up"),
        mimeType: "application/zip",
        name: "my-export.zip",
      });

    for (const preview of previews) {
      host.preview = preview;
      await choose();
      if (preview.can === "not") {
        await panel.getByText(preview.refused).waitFor();
        continue;
      }
      await panel.locator(".count").waitFor();
      expect(await panel.locator(".count").innerText()).toBe(
        String(preview.new)
      );
      // Its name on his own computer, not Life's.
      expect(await wordsOf(panel.locator(".fact dd"))).toEqual([
        String(preview.known),
        preview.usage,
        "my-export.zip",
      ]);
      if (preview.new === 0) {
        expect(await panel.getByText("Import", { exact: true }).count()).toBe(
          0
        );
        await panel.getByText("Choose another file").click();
      } else {
        if (preview === previews[0]) {
          await capture(page, "import-found");
        }
        await page.reload();
        await nodeIn(page, "chatgpt").click();
        await panel.getByText("Import a new export").click();
      }
      await panel.getByText("Drop your export here").waitFor();
    }
    // Imports alone: the setup page the test before left may still ask for its own commands (`pair --link`).
    const imports = host.ran.filter(([command]) => command === "import");
    expect(imports.map((args) => args.includes("--dry"))).toEqual(
      previews.map(() => true)
    );

    host.preview = previews[0];
    await choose();
    await panel.locator(".count").waitFor();
    let end: (said: { code: number; error?: string }) => void = () => undefined;
    host.run = () =>
      new Promise((done) => {
        end = done;
      });
    await panel.getByText("Import", { exact: true }).click();
    await panel.getByText("Reading. You can close this.").waitFor();
    await page.keyboard.press("Escape");
    await nodeIn(page, "chatgpt").click();
    await panel.getByText("Import a new export").click();
    await panel.getByText("Reading. You can close this.").waitFor();
    end({ code: 1, error: "at line 3 of parse.ts" });
    await panel.getByText("The import stopped before the end.").waitFor();
    expect(await panel.locator(".status.bad").count()).toBe(1);
    expect(host.ran.at(-1)).not.toContain("--dry");
    expect(errors).toEqual([]);
    await page.close();
  },
  30_000
);

inBrowser(
  "what an import could not read stands on its node, not in red, once Import or Continue ends",
  async () => {
    const overview = stateOf("all-good");
    const chatgpt = overview.sources.find((n) => n.id === "chatgpt");
    if (!chatgpt) {
      throw new Error("no chatgpt");
    }
    chatgpt.action = {
      does: { kind: "import", source: "chatgpt" },
      words: "Import a new export",
    };
    host.overview = overview;
    const page = await drawn(await windowOf());
    const panel = page.locator(".panel");
    const note = panel.getByText("Life couldn’t read 3 conversations.");
    /** Holds the next import: once it has begun, what ends it. */
    const holdImport = () =>
      new Promise<() => void>((begun) => {
        host.run = (_args, _input, onLine) =>
          new Promise((done) => {
            begun(() => {
              onLine(
                JSON.stringify({
                  failed: 0,
                  note: "Life couldn’t read 3 conversations. Everything else is imported.",
                })
              );
              done({ code: 0 });
            });
          });
      });

    await nodeIn(page, "chatgpt").click();
    await panel.getByText("Import a new export").click();
    await panel.locator("input").setInputFiles({
      buffer: Buffer.from("made up"),
      mimeType: "application/zip",
      name: "my-export.zip",
    });
    await panel.locator(".count").waitFor();
    const importing = holdImport();
    await panel.getByText("Import", { exact: true }).click();
    await panel.getByText("Reading. You can close this.").waitFor();
    // It ends while he looks elsewhere, and is still there when he comes back.
    await page.keyboard.press("Escape");
    const ended = page.waitForResponse(`${origin}/overview/import`);
    (await importing)();
    await (await ended).finished();
    await nodeIn(page, "chatgpt").click();
    await note.waitFor();
    expect(await panel.locator(".status.bad").count()).toBe(0);
    expect(await panel.locator(".status").allInnerTexts()).toContain(
      chatgpt.status
    );
    // Read once, it goes with the panel.
    await page.keyboard.press("Escape");
    await nodeIn(page, "chatgpt").click();
    expect(await note.count()).toBe(0);
    await page.keyboard.press("Escape");

    chatgpt.action = {
      does: { kind: "continue_import", source: "chatgpt" },
      words: "Continue",
    };
    await nodeIn(page, "chatgpt").click();
    const continuing = holdImport();
    await panel.getByText("Continue", { exact: true }).click();
    await panel.getByText("Importing…").waitFor();
    (await continuing)();
    await note.waitFor();
    expect(await panel.locator(".status.bad").count()).toBe(0);
    expect(host.ran.at(-1)).toEqual(["import", "--continue", "chatgpt"]);
    expect(errors).toEqual([]);
    await page.close();
  },
  20_000
);

inBrowser(
  "a backup key that is made while the window is open takes him to setup, which shows it",
  async () => {
    const page = await drawn(await windowOf());
    await page.waitForTimeout(400);
    expect(page.url()).toBe(`${origin}/overview`);
    host.isKeyUnsaved = true;
    await page.waitForURL(`${origin}/`);
    expect(await page.evaluate(() => sessionStorage.getItem("step"))).toBe(
      "backup"
    );
    expect(errors).toEqual([]);
    await page.close();
  },
  20_000
);

inBrowser(
  "Activity says every line, asks for each layer, and opens down to the log's own line",
  async () => {
    const page = await drawn(await windowOf());
    await page.getByRole("button", { name: "Activity" }).click();
    const entries = page.locator(".entry");
    await entries.first().waitFor();
    expect(await entries.count()).toBe(activityPage.lines.length);
    for (const [i, line] of activityPage.lines.entries()) {
      const words = await wordsOf(entries.nth(i).locator("span"));
      expect(words).toEqual([
        line.words,
        ...(line.detail === null ? [] : [line.detail]),
        ...(line.times > 1 ? [`${line.times} times`] : []),
      ]);
      expect(await entries.nth(i).locator("span.bad").count()).toBe(
        line.isFailure ? 1 : 0
      );
    }
    await capture(page, "activity");
    for (const [words, layer] of [
      ["Sources", "capture"],
      ["Memory", "memory"],
      ["Agents", "agents"],
      ["Full log", "full"],
    ] as const) {
      await page.locator(".layers").getByText(words, { exact: true }).click();
      await entries.first().waitFor();
      expect(host.asked).toContain(`/status/overview/activity?layer=${layer}`);
    }

    // A line with a conversation behind it: its words, then more of them, then the log.
    host.text = { ...activityText, more: 40 };
    const at = activityPage.lines.findIndex((line) => line.opens.length > 0);
    const item = page.locator(".log > li").nth(at);
    await item.locator(".entry").click();
    await item.getByText("I’ll bring the tent").waitFor();
    expect(host.asked.at(-1)).not.toContain("from=");
    await item.getByText("Show more").click();
    await item.getByText("See you there").waitFor();
    expect(await item.locator("pre").isVisible()).toBe(false);
    await item.getByText("Show log").click();
    expect(JSON.parse(await item.locator("pre").innerText())).toEqual(
      activityPage.lines[at]?.raw
    );
    await capture(page, "activity-opened");

    // Reads in between leave it open; one with nothing behind it is the log at once.
    await page.waitForTimeout(400);
    expect(await item.locator("pre").isVisible()).toBe(true);
    const plain = page.locator(".log > li").first();
    await plain.locator(".entry").click();
    expect(await plain.locator("pre").isVisible()).toBe(true);
    host.text = undefined;
    await item.locator(".entry").click();
    await item.locator(".entry").click();
    await item.getByText("Deleted since.").waitFor();
    await page.keyboard.press("Escape");
    await nodeIn(page, "memory").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  },
  30_000
);

inBrowser(
  "what a stranger wrote is words, wherever it stands",
  async () => {
    const evil = `<img src=x onerror="globalThis.owned=1"><script>globalThis.owned=1</script>`;
    const overview = stateOf("all-good");
    const [node] = overview.sources;
    if (!node) {
      throw new Error("no source");
    }
    Object.assign(node, {
      about: evil,
      action: { does: { kind: "older_chats" }, words: evil },
      facts: [
        { label: evil, value: evil },
        { label: "Web address", value: `https://${evil}` },
      ],
      icon: `x") ${evil}`,
      line: evil,
      name: evil,
      privacy: evil,
      recent: [{ id: evil, isFailure: true, when: evil, words: evil }],
      recentTitle: evil,
      status: evil,
    });
    overview.headline = evil;
    overview.detail = evil;
    host.overview = overview;
    host.text = { id: "u", more: null, text: evil, title: evil };
    host.lines = {
      cursor: null,
      lines: [
        {
          ...activityPage.lines[0],
          detail: evil,
          id: evil,
          opens: ["u"],
          raw: { error: evil },
          words: evil,
        },
      ],
    };
    const page = await drawn(await windowOf());
    expect(await page.locator("h1:visible").innerText()).toBe(evil);
    await nodeIn(page, node.id).click();
    expect(await page.locator(".panel h2").innerText()).toBe(evil);
    expect(await page.locator(".panel .fact dd").first().innerText()).toBe(
      evil
    );
    // An address is whole and copied, never a link.
    expect(await page.locator("a").count()).toBe(0);
    await page.getByRole("button", { name: "Activity" }).click();
    await page.locator(".entry").click();
    await page.locator(".words h3").waitFor();
    expect(await page.locator(".words p").innerText()).toBe(evil);
    await page.getByText("Show log").click();
    expect(JSON.parse(await page.locator("pre").innerText())).toEqual({
      error: evil,
    });
    expect(
      await page.evaluate(() => [
        "owned" in globalThis,
        document.querySelectorAll("img[src=x], #page script").length,
      ])
    ).toEqual([false, 0]);
    expect(errors).toEqual([]);

    // And were one ever drawn as markup, the policy runs none of it.
    expect(
      await page.evaluate(() => {
        const script = document.createElement("script");
        try {
          script.textContent = "globalThis.owned = 1";
          document.body.append(script);
        } catch {
          return "refused";
        }
        return "owned" in globalThis ? "ran" : "refused";
      })
    ).toBe("refused");
    await page.close();
  },
  20_000
);

inBrowser(
  "no answer is said in words, a lost key names the way back, and a narrow window keeps every node in reach",
  async () => {
    host.overview = undefined;
    let answer: () => void = () => undefined;
    const hold = () => {
      host.held = new Promise((done) => {
        answer = done;
      });
    };
    hold();
    const page = await windowOf({ height: 800, width: 480 });
    await page.getByText("Starting Life…").waitFor();
    // A host slower than the poll is waited for, never asked again and again.
    await page.waitForTimeout(500);
    expect(host.asked).toEqual(["/status/overview"]);
    answer();
    await page.getByText("Life isn’t answering").waitFor();
    await page.getByText("or choose Open Life in the L menu").waitFor();
    hold();
    host.overview = stateOf("everything");
    await page.getByRole("button", { name: "Try again" }).click();
    answer();
    await nodeIn(page, "backup").click();
    await page.locator(".panel h2", { hasText: "Backup" }).waitFor();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
    await page.evaluate(() => sessionStorage.setItem("key", "wrong"));
    await page.reload();
    await page.getByText("This page is no longer connected").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  },
  20_000
);

/** A made-up day on this PC's screen that ends now. */
function dayOf(titles: readonly (readonly [number, string, string])[]) {
  const now = Date.now();
  return {
    apps: [
      { app: "msedge", excludedAs: null, name: "Microsoft Edge" },
      { app: "olk", excludedAs: null, name: "Outlook" },
      { app: "Diary", excludedAs: "Diary", name: "Diary" },
    ],
    count: titles.length,
    from: new Date(now - 8 * 60 * 60_000).toISOString(),
    marks: titles.map(([minutes, appName, title]) => ({
      app: appName === "Outlook" ? "olk" : "msedge",
      appName,
      at: new Date(now - minutes * 60_000).toISOString(),
      title,
    })),
  };
}
const DAY = [
  [4, "Microsoft Edge", "Tyres for a 28 inch wheel"],
  [9, "Outlook", "Invoice from the garage"],
  [50, "Microsoft Edge", "Paint colours for the hallway"],
  [140, "Microsoft Edge", "<b>Train times</b>"],
  [320, "Outlook", "Keys for Saturday"],
] as const;

test("today's screen wants the key, and forgetting takes a real time from this page alone", async () => {
  host.today = dayOf(DAY);
  const url = `${origin}/overview/screen`;
  expect((await fetch(url)).status).toBe(401);
  const read = await fetch(url, { headers: { authorization } });
  expect(await read.json()).toEqual(host.today);
  host.today = undefined;
  expect((await fetch(url, { headers: { authorization } })).status).toBe(503);
  const ran = host.ran.length;
  for (const body of [
    {},
    { minutes: 0 },
    { minutes: 1441 },
    { minutes: "9" },
  ]) {
    expect(
      (await post("/overview/screen/forget", JSON.stringify(body))).status
    ).toBe(400);
  }
  expect(
    (
      await post("/overview/screen/forget", '{"minutes":9}', {
        origin: "http://evil.example",
      })
    ).status
  ).toBe(403);
  expect(host.ran).toHaveLength(ran);
});

inBrowser(
  "one level under Remember the screen: his day as marks, a time shows what goes, and an app is excluded",
  async () => {
    host.overview = stateOf("all-good");
    host.today = dayOf(DAY);
    const page = await drawn(await windowOf());
    await nodeIn(page, "computer").click();
    await page.getByRole("button", { name: "Remember the screen" }).click();
    await page.locator(".seen").first().waitFor();
    expect(await page.locator(".seen").count()).toBe(5);
    expect(await page.locator(".seen.going").count()).toBe(0);
    await capture(page, "screen-today");

    await page.getByRole("button", { name: "Last hour" }).click();
    expect(await page.locator(".seen.going").count()).toBe(3);
    expect(
      await wordsOf(page.locator("ul.going li > span:nth-child(2)"))
    ).toEqual(DAY.slice(0, 3).map((mark) => mark[2]));
    await capture(page, "screen-forget");

    // No answer: said, and tried again. Then they are gone.
    let forgetFails = true;
    host.run = (args, _input, onLine) => {
      if (args[1] === "forget") {
        if (forgetFails) {
          return Promise.resolve({ code: 1 });
        }
        host.today = dayOf(DAY.slice(3));
        return Promise.resolve({ code: 0 });
      }
      onLine(JSON.stringify(host.today));
      return Promise.resolve({ code: 0 });
    };
    await page.getByRole("button", { name: "Forget 3 windows" }).click();
    await page.getByText("can’t tell if they’re gone").waitFor();
    forgetFails = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByText("✓ Forgotten").waitFor();
    host.run = undefined;
    const minutes = Number(
      host.ran.findLast((args) => args[1] === "forget")?.at(2)
    );
    expect(minutes).toBeGreaterThan(60);
    expect(minutes).toBeLessThan(61);
    await page.waitForFunction(
      () => document.querySelectorAll(".seen").length === 2
    );

    await page.getByRole("button", { name: "Outlook" }).click();
    await page.getByRole("button", { name: "Other app" }).click();
    await page.getByLabel("Its name").fill("Paint");
    await page.keyboard.press("Enter");
    await page.locator("dialog").waitFor({ state: "detached" });
    await expect
      .poll(() => host.ran.filter((args) => args[0] === "settings"))
      .toEqual([
        ["settings", "choose", "screen-app:Outlook", "excluded"],
        ["settings", "choose", "screen-app:Paint", "excluded"],
      ]);
    // Escape goes back up, then closes.
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Open at login" })
      .or(page.getByRole("switch", { name: "Open at login" }))
      .waitFor();
    expect(errors).toEqual([]);
    await page.close();
  },
  20_000
);

test("settings read and write routes proxy to the gateway and notify on mutation", async () => {
  const got = await fetch(`${origin}/status/settings`, {
    headers: { authorization },
  });
  expect(got.status).toBe(200);
  expect(await got.json()).toEqual(host.settingsView);

  const saved = await post(
    "/status/settings",
    JSON.stringify({
      changes: [{ key: "updates.auto", value: false }],
      confirmed: false,
    })
  );
  expect(saved.status).toBe(200);
  expect(host.settingsWrites).toEqual([
    { changes: [{ key: "updates.auto", value: false }], confirmed: false },
  ]);
  expect(host.settingsMutations).toBe(1);

  host.settingsView = undefined;
  expect(
    (await fetch(`${origin}/status/settings`, { headers: { authorization } }))
      .status
  ).toBe(503);
  expect(
    (
      await post(
        "/status/settings",
        JSON.stringify({ changes: [{ key: "updates.auto", value: true }] })
      )
    ).status
  ).toBe(503);
});

inBrowser(
  "Settings view filters universal sections, searches, edits through POST /status/settings, and confirms destructive changes",
  async () => {
    host.overview = stateOf("all-good");
    const page = await drawn(await windowOf());

    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator(".settings h1", { hasText: "Settings" }).waitFor();

    // Universal scope excludes phone.* and host.unlockFromPhone; Developer sits separately.
    await page.getByText("Automatic updates").waitFor();
    expect(await page.getByText("Phone theme").count()).toBe(0);
    expect(await page.getByText("Unlock from iPhone").count()).toBe(0);
    expect(
      await page
        .locator(".settings-nav-item", { hasText: "Changed by you" })
        .innerText()
    ).toContain("2");
    expect(
      await page.locator(".settings-nav-item", { hasText: "Developer" }).count()
    ).toBe(1);

    // Search finds settings across sections (including developer) and respects universal scope.
    const search = page.getByRole("searchbox", { name: "Search settings" });
    await search.fill("diagnostic");
    await page.getByText("Diagnostic logs", { exact: true }).waitFor();
    expect(await page.locator(".setting-card").count()).toBe(1);
    await search.fill("phone");
    await page.getByText("No matching settings.").waitFor();
    await page.getByRole("button", { name: "Clear search" }).click();

    // Toggle a switch in General -> writes through POST /status/settings and refreshes Changed count.
    const autoSwitch = page.getByRole("switch", { name: "Automatic updates" });
    await autoSwitch.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-setting="updates.auto"] [role="switch"]')
          ?.getAttribute("aria-checked") === "false"
    );
    expect(host.settingsWrites.at(-1)).toEqual({
      changes: [{ key: "updates.auto", value: false }],
      confirmed: false,
    });

    // Destructive reset on disable-ruled cap prompts confirmation first.
    await page.locator(".settings-nav-item", { hasText: "AI" }).click();
    const capCard = page.locator('[data-setting="ai.monthlyCap"]');
    await capCard.getByRole("button", { name: "Reset" }).click();
    const dialog = page.locator("dialog");
    await dialog.getByText("Remove spending cap?").waitFor();
    await dialog.getByRole("button", { name: "Remove cap" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(host.settingsWrites.at(-1)).toEqual({
      changes: [{ key: "ai.monthlyCap", value: null }],
      confirmed: true,
    });

    // Escape returns to Overview and focuses Settings button.
    await page.keyboard.press("Escape");
    await page.locator(".home:not([hidden])").waitFor();
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
      "Settings"
    );
    expect(errors).toEqual([]);
    await page.close();
  },
  25_000
);

inBrowser(
  "Overview UX polish: typography parity, dark switch knob, in-place SVG flow, copy fallback, and Settings focus/Escape",
  async () => {
    const overview = stateOf("everything");
    host.overview = overview;
    const page = await drawn(await windowOf());

    // 1. Typography parity: body uses system sans, display headings use DM Sans.
    const fonts = await page.evaluate(() => {
      const h1 = document.querySelector("h1");
      return {
        body: getComputedStyle(document.body).fontFamily,
        h1: h1 ? getComputedStyle(h1).fontFamily : "",
      };
    });
    expect(fonts.body).not.toContain("DM Sans");
    expect(fonts.h1).toContain("DM Sans");

    // 2. Dark-mode switch knob uses --fg (cream), not --paper (dark).
    await page.emulateMedia({ colorScheme: "dark" });
    await nodeIn(page, "computer").click();
    await page.locator(".panel .switch").first().waitFor();
    const switchColors = await page.evaluate(() => {
      const sw = document.querySelector(".panel .switch");
      const probe = document.createElement("span");
      probe.style.color = "var(--fg)";
      document.body.append(probe);
      const fg = getComputedStyle(probe).color;
      probe.remove();
      return {
        fg,
        knob: sw ? getComputedStyle(sw, "::after").backgroundColor : "",
      };
    });
    expect(switchColors.knob).toBe(switchColors.fg);

    // Panel slide-out completes cleanly after Escape.
    await page.keyboard.press("Escape");
    await page.locator(".panel").waitFor({ state: "hidden" });

    // 3. SVG .flow element is updated in place on hover/blur (not recreated).
    const firstId = overview.sources[0]?.id ?? "";
    const sameFlowNode = await page.evaluate((id) => {
      const flowBefore = document.querySelector(
        `[data-flow="${CSS.escape(id)}"]`
      );
      const btn = document.querySelector<HTMLElement>(
        `[data-node="${CSS.escape(id)}"]`
      );
      btn?.dispatchEvent(new MouseEvent("mouseenter"));
      const flowDuring = document.querySelector(
        `[data-flow="${CSS.escape(id)}"]`
      );
      const litOpacity =
        flowDuring instanceof SVGElement ? Number(flowDuring.style.opacity) : 0;
      btn?.dispatchEvent(new MouseEvent("mouseleave"));
      const flowAfter = document.querySelector(
        `[data-flow="${CSS.escape(id)}"]`
      );
      return {
        litOpacity,
        sameAfter: flowBefore === flowAfter && flowBefore !== null,
        sameDuring: flowBefore === flowDuring && flowBefore !== null,
      };
    }, firstId);
    expect(sameFlowNode).toEqual({
      litOpacity: 0.9,
      sameAfter: true,
      sameDuring: true,
    });

    // 4. Copy chip handles clipboard failure gracefully with "Couldn’t copy".
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new Error("denied")),
        },
      });
    });
    await page.getByRole("button", { name: "Activity" }).click();
    const at = activityPage.lines.findIndex((line) => line.opens.length > 0);
    const item = page.locator(".log > li").nth(at);
    await item.locator(".entry").click();
    const copyBtn = item.getByRole("button", { name: "Copy" });
    await copyBtn.waitFor();
    await copyBtn.click();
    await item.getByRole("button", { name: "Couldn’t copy" }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".home:not([hidden])").waitFor();

    // 5. Settings preserves focus across redraws and uses smart two-step Escape.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator(".settings h1", { hasText: "Settings" }).waitFor();

    // Info toggle preserves focus across detail.replaceChildren.
    const infoBtn = page
      .locator('[data-setting="updates.auto"] .setting-info-toggle')
      .first();
    await infoBtn.focus();
    await infoBtn.click();
    expect(
      await page.evaluate(() => {
        const el = document.activeElement;
        const card = el?.closest("[data-setting]");
        return (
          card instanceof HTMLElement &&
          card.dataset.setting === "updates.auto" &&
          el instanceof HTMLElement &&
          el.dataset.focus === "info"
        );
      })
    ).toBe(true);

    // Switch toggle preserves focus across async busy -> enabled redraw.
    const autoSwitch = page.getByRole("switch", { name: "Automatic updates" });
    await autoSwitch.focus();
    await autoSwitch.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-setting="updates.auto"] [role="switch"]')
          ?.getAttribute("aria-checked") === "false"
    );
    expect(
      await page.evaluate(() => {
        const el = document.activeElement;
        const card = el?.closest("[data-setting]");
        return (
          card instanceof HTMLElement &&
          card.dataset.setting === "updates.auto" &&
          el instanceof HTMLElement &&
          el.dataset.focus === "control"
        );
      })
    ).toBe(true);

    // First Escape clears active search and keeps Settings open; second Escape closes Settings.
    const search = page.getByRole("searchbox", { name: "Search settings" });
    await search.fill("diagnostic");
    await page.getByText("Diagnostic logs", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    expect(await search.inputValue()).toBe("");
    expect(await page.locator(".settings").isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator(".home:not([hidden])").waitFor();
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
      "Settings"
    );

    expect(errors).toEqual([]);
    await page.close();
  },
  30_000
);

inBrowser(
  "Pair later offers optional setup without opening a second wizard",
  async () => {
    const page = await windowOf();
    try {
      await page.goto(setup.url.replace("/#", "/overview?end=pairLater#"));
      await page.getByText("You can pair your phone anytime.").waitFor();
      expect(await wordsOf(page.locator(".setup-choices strong"))).toEqual([
        "AI account",
        "Connect apps",
        "Backup",
        "Phone",
      ]);
      await page.getByRole("button", { name: "Show Life" }).click();
      await drawn(page);
    } finally {
      await page.close();
    }
  }
);

test("endNoticeFor gates You’re connected on real overview readiness", () => {
  expect(endNoticeFor("pairLater", undefined).title).toBe("Life is running");
  expect(endNoticeFor("connected", undefined).title).toBe("Checking Life…");

  const ready = stateOf("all-good");
  expect(endNoticeFor("connected", ready).title).toBe("You’re connected");

  const broken = stateOf("source-stopped");
  const brokenNotice = endNoticeFor("connected", broken);
  expect(brokenNotice.title).toBe("Connected — a few things still need you");
  expect(brokenNotice.detail).toContain(broken.headline);

  const unchecked: Overview = {
    ...ready,
    detail: "Life couldn’t check Backup just now.",
    headline: "No problem found",
    life: ready.life.map((n, index) =>
      index === 0 ? { ...n, health: "unknown" as const } : n
    ),
    needsHim: null,
  };
  const uncheckedNotice = endNoticeFor("connected", unchecked);
  expect(uncheckedNotice.title).toBe("Connected — still checking");
  expect(uncheckedNotice.title).not.toBe("You’re connected");
  expect(endNoticeFor("connected", undefined).detail).toContain(
    "this computer"
  );
  expect(endNoticeFor("connected", ready).detail).toContain("this computer");
  expect(
    noticeNowOf({
      computerSentenceStart: () => "This PC",
      endNoticeKind: undefined,
      failures: 0,
      isInApp: true,
      isNotFound: false,
      isRefused: true,
      nativeHost: undefined,
      overview: undefined,
    })?.title
  ).toBe("This PC is no longer paired");
});
