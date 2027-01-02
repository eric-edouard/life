import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { createSetupActions, googleSignInWhy } from "./setup/setup-actions.js";
import { createAddressActions } from "./setup/setup-address.js";
import { AGENTS } from "./setup/setup-agents.js";
import {
  isAlone,
  aiCommand,
  aiIntegration,
  enterPair,
  hasEnabledSources,
  integrationWithId,
  isHistoryEligible,
  LANGS,
  live,
  nextStep,
  notePhoneOnPairStep,
  phoneOriginProblem,
  picked,
  progressDotKeyOf,
  progressSteps,
  S,
  skipAppsDestination,
  sources,
  stepNow,
  needsIdentity,
} from "./setup/setup-state.js";
import {
  createStepsUI,
  elapsedOf,
  progressOf,
  speechStatusOf,
  stepAnswerOf,
} from "./setup/setup-steps.js";

const before = structuredClone(S);
afterEach(() => {
  Object.assign(S, structuredClone(before));
});

describe("windows-setup-progress", () => {
  test("a line ending in (NN%) is a determinate share; any other line is a label alone", () => {
    expect(
      progressOf("Downloading speech models… 1.2 of 2.6 GB (46%)")
    ).toEqual({
      label: "Downloading speech models… 1.2 of 2.6 GB",
      pct: 46,
    });
    expect(progressOf("Checking speech files and software…")).toEqual({
      label: "Checking speech files and software…",
      pct: null,
    });
    expect(progressOf("Almost there (120%)").pct).toBe(100);
    expect(progressOf("(12%) at the start").pct).toBeNull();
  });

  test("elapsed time reads m:ss, then h:mm:ss", () => {
    expect(elapsedOf(0)).toBe("0:00");
    expect(elapsedOf(83_000)).toBe("1:23");
    expect(elapsedOf(45 * 60_000)).toBe("45:00");
    expect(elapsedOf(3_723_000)).toBe("1:02:03");
  });

  const ui = (over: Record<string, unknown>) =>
    createStepsUI({
      aiIntegration,
      aiPicks: () => [],
      FAR: [],
      hasEnabledSources: () => true,
      integrationWithId: () => undefined,
      LANGS: ["English"],
      phoneOriginProblem: () => "",
      picked: () => null,
      provider: () => "Life",
      S: Object.assign(S, over),
      sources: () => [],
    });

  test("the speech install shows a fixed progress frame with its clock and Cancel", () => {
    const html = speechStatusOf({
      line: "Downloading… (3%)",
      since: 1000,
      state: "running",
    });
    expect(speechStatusOf({ line: "Disk full", state: "failed" })).toContain(
      "Retry speech setup"
    );
    expect(
      speechStatusOf({ line: "Installed", state: "installed" })
    ).not.toContain("Retry");
    expect(html).toContain('id="progress"');
    expect(html).toContain('data-since="1000"');
    expect(html).toContain('data-cancel="speech"');
    // The frame never carries the line itself: setup.js fills it in place, so a new line redraws nothing.
    expect(html).not.toContain("Downloading");
  });

  test("windows-setup-far-blank: How far back, still reading, stops loading after 5 seconds and offers Retry or Skip", () => {
    S.ints = [
      { id: "ai", state: "working" },
      { group: "sources", id: "google", state: "working" },
    ];
    S.farSince = undefined;
    S.farTimedOut = false;
    const loading = ui({}).far();
    expect(loading).toContain("Reading what your sources hold…");
    expect(loading).toContain("data-since=");
    expect(loading).toContain("data-skip");
    expect(loading).toContain("data-check-far");

    // After the 5-second bound, spinner stops and Retry + Skip remain available.
    S.farTimedOut = true;
    const timedOut = ui({}).far();
    expect(timedOut).not.toContain('class="spin"');
    expect(timedOut).toContain("Retry");
    expect(timedOut).toContain("data-skip");
    S.farTimedOut = false;
  });

  test("a PC Life couldn't read says so instead of reading forever", () => {
    expect(ui({ computer: false }).computer()).toContain(
      "couldn’t read this PC"
    );
  });

  test("windows-setup-far-blank: only a new step plays the entrance, and it never leaves a step hidden", () => {
    const css = readFileSync(
      new URL("setup/setup.css", import.meta.url),
      "utf-8"
    );
    const js = readFileSync(
      new URL("setup/setup.js", import.meta.url),
      "utf-8"
    );
    expect(css).not.toMatch(/\.body > \*\s*\{[^}]*animation/);
    expect(css).toMatch(/\.body\.enter > \*\s*\{[^}]*animation/);
    expect(css).not.toContain("filter: blur");
    expect(js).toContain(
      'setTimeout(() => body.classList.remove("enter"), 700)'
    );
  });
});

describe("windows-setup-closing", () => {
  const ui = () =>
    createStepsUI({
      aiIntegration,
      aiPicks: () => [],
      FAR: [],
      hasEnabledSources: () => true,
      integrationWithId: () => undefined,
      LANGS: ["English"],
      phoneOriginProblem: () => "",
      picked: () => null,
      provider: () => "Life",
      S,
      sources: () => [],
    });

  test("windows-pair-stuck: waiting for the phone has a clock and, after 3 minutes, what to check, a new code and no duplicate skip", () => {
    Object.assign(S, {
      app: { started: true },
      code: "ABC123",
      link: "life://pair?code=ABC123",
      pairSince: 5000,
      pairedAtEntry: false,
    });
    const html = ui().pair();
    expect(html).toContain("Waiting for your phone…");
    expect(html).toContain('data-since="5000"');
    expect(html).toContain(`data-show-after="${5000 + 180_000}"`);
    expect(html).toContain("Not paired yet");
    expect(html).toContain("data-code>New code");
    expect(html).toContain("data-check-pair");
    expect(html).not.toContain("data-pair-later");
    expect(html).toContain('data-copy-text="ABC123"');
  });

  test("the closing screen shows You're connected when paired (honest web address states) and Life is running with direct actions when deferred", () => {
    Object.assign(S, {
      app: { phonePaired: true, started: true },
      done: true,
      settings: { sources: ["voice"], voice: { transcriber: "local" } },
      web: null,
      webState: "checking",
    });
    const checkingHtml = ui().done();
    expect(checkingHtml).toContain("You’re connected");
    expect(checkingHtml).toContain("Checking…");
    expect(checkingHtml).not.toContain(".hostedbyme.app");
    expect(checkingHtml).toContain(
      "Voice notes are transcribed here on this PC."
    );
    expect(checkingHtml).toContain("Pair an app…");
    expect(checkingHtml).toContain("More settings");
    expect(stepAnswerOf("done", { S, sources: () => [] })).toBe("Done");

    // Failed web-address read shows honest Couldn't check + Retry instead of claiming Setting up.
    S.webState = "failed";
    const failedHtml = ui().done();
    expect(failedHtml).toContain("Couldn’t check");
    expect(failedHtml).toContain("data-retry-web");
    expect(failedHtml).not.toContain("Setting up…");

    // Loaded with no address offers Set up.
    S.webState = "loaded";
    expect(ui().done()).toContain("Not set up");

    // Once address has its certificate (expires != null), the live URL appears with Copy.
    S.web = {
      address: "https://k7p2m9x4qa.hostedbyme.app",
      canChange: true,
      expires: "2027-03-01T00:00:00Z",
    };
    const readyHtml = ui().done();
    expect(readyHtml).toContain("https://k7p2m9x4qa.hostedbyme.app");
    expect(readyHtml).toContain(
      'data-copy-text="https://k7p2m9x4qa.hostedbyme.app"'
    );
    expect(readyHtml).not.toContain("Setting up…");

    // Address without certificate (expires: null) shows Setting up… and never claims remote-ready.
    S.web = {
      address: "https://k7p2m9x4qa.hostedbyme.app",
      expires: null,
    };
    expect(ui().done()).toContain("Setting up…");
    expect(ui().done()).not.toContain("https://k7p2m9x4qa.hostedbyme.app");

    // Deferred pairing ("Pair later") stays neutral and exposes AI, Connect apps, Backup, and Pair directly.
    S.app = { phonePaired: false, started: true };
    const deferredHtml = ui().done();
    expect(deferredHtml).toContain("Life is running");
    expect(deferredHtml).toContain("You can pair your phone anytime.");
    expect(deferredHtml).not.toContain("You’re connected");
    expect(deferredHtml).not.toContain("Almost ready");
    expect(deferredHtml).not.toContain("What’s ready");
    expect(deferredHtml).toContain("data-close-page>Close for now");
    expect(deferredHtml).toContain("data-accounts>Set up");
    expect(deferredHtml).toContain('data-open-step="sources">Choose');
    expect(deferredHtml).toContain('data-open-step="backup">Set up');
    expect(deferredHtml).toContain('data-open-step="pair">Pair');
    expect(stepAnswerOf("done", { S, sources: () => [] })).toBe("Show Life");

    // Pairing confirms the phone, even when the owner deferred AI, and routes directly to AI setup (not agents).
    S.app = { phonePaired: true, started: true };
    S.settings = { aiDeferred: true };
    S.ints = [];
    const pairedLater = ui().done();
    expect(pairedLater).toContain("Connected — a few things still need you");
    expect(pairedLater).toContain("Choose an AI account");
    expect(pairedLater).toContain('data-open-step="ai">Choose AI');
    expect(pairedLater).toContain("Not set up");
    expect(pairedLater).not.toContain('data-open-step="agents"');
    S.settings = {};

    // Paired with a broken capability never claims "You’re connected".
    S.app = { phonePaired: true, started: true };
    S.ints = [{ id: "gmail", state: "broken" }];
    const brokenHtml = ui().done();
    expect(brokenHtml).toContain("Connected — a few things still need you");
    expect(brokenHtml).not.toContain("You’re connected");
    S.ints = [];
  });

  test("paired closing routes confirmed missing Memory AI to AI setup, keeps quota pause and generic failures neutral, and separates Ask Life paths", () => {
    const readyOverview = {
      agents: { configured: "Chosen by you", effective: "Claude" },
      askLife: {
        configured: "Chosen by you",
        effective: "Claude",
        instanceId: "claudeAgent",
        source: "custom",
      },
      at: "2027-01-02T12:00:00Z",
      choicesAt: "2027-01-02T11:59:30Z",
      memory: { engine: "claude", provider: "Claude" },
    };
    S.hasBackup = true;
    S.settings = { engine: "claude", sources: ["gmail"] };

    // Confirmed missing Memory AI (waiting_on_user / openStep: "ai") routes directly to AI setup.
    S.app = { aiOverview: readyOverview, phonePaired: true, started: true };
    S.ints = [
      {
        id: "ai",
        openStep: "ai",
        state: "waiting_on_user",
        why: "Sign in to Claude to start memory.",
      },
    ];
    const missingMemory = ui().done();
    expect(missingMemory).toContain("Connected — a few things still need you");
    expect(missingMemory).toContain("Finish Memory AI setup");
    expect(missingMemory).toContain('data-open-step="ai">Open AI setup');
    expect(missingMemory).not.toContain('data-open-step="agents"');

    // Quota pause keeps neutral status with no spurious Memory AI setup prompt.
    S.app = {
      aiOverview: {
        ...readyOverview,
        memory: {
          engine: "claude",
          isPausedReserve: true,
          provider: "Claude",
          status: "82% used, paused until tomorrow at 02:15",
        },
      },
      phonePaired: true,
      started: true,
    };
    S.ints = [{ id: "ai", state: "working" }];
    const quotaPaused = ui().done();
    expect(quotaPaused).toContain("82% used, paused until tomorrow at 02:15");
    expect(quotaPaused).not.toContain("Finish Memory AI setup");
    expect(quotaPaused).not.toContain('data-open-step="ai"');

    // Confirmed refused key (broken with openStep: "ai") also routes to AI setup.
    S.app = { aiOverview: readyOverview, phonePaired: true, started: true };
    S.ints = [
      {
        id: "ai",
        openStep: "ai",
        state: "broken",
        why: "OpenRouter no longer accepts your key. Sign in to OpenRouter again on your computer.",
      },
    ];
    const refusedKey = ui().done();
    expect(refusedKey).toContain("Finish Memory AI setup");
    expect(refusedKey).toContain('data-open-step="ai">Open AI setup');

    // Generic outage (broken without openStep) and failed checks (isUnread) keep neutral status with no false setup.
    S.ints = [
      {
        id: "ai",
        state: "broken",
        why: "Can't reach api.anthropic.com: no internet, or it is down.",
      },
    ];
    const outage = ui().done();
    expect(outage).toContain(
      "Can't reach api.anthropic.com: no internet, or it is down."
    );
    expect(outage).not.toContain("Finish Memory AI setup");
    expect(outage).not.toContain('data-open-step="ai"');

    S.ints = [
      {
        id: "ai",
        isUnread: true,
        state: "waiting_on_user",
        why: "Life couldn’t check your Claude sign-in. Life will try again.",
      },
    ];
    const unread = ui().done();
    expect(unread).toContain(
      "Life couldn’t check your Claude sign-in. Life will try again."
    );
    expect(unread).not.toContain("Finish Memory AI setup");
    expect(unread).not.toContain('data-open-step="ai"');

    // Memory-only (OpenRouter ready for memory) routes Ask Life setup to AI accounts.
    S.settings = { engine: "openrouter", sources: ["gmail"] };
    S.ints = [{ id: "ai", state: "working" }];
    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: {
          configured: "DeepSeek covers memory only",
          effective: "No account",
          hasNoAccount: true,
        },
        askLife: {
          configured: "DeepSeek covers memory only",
          effective: "No account",
          hasNoAccount: true,
          source: "memory_only",
        },
        memory: { engine: "openrouter", provider: "OpenRouter" },
      },
      phonePaired: true,
      started: true,
    };
    const memoryOnly = ui().done();
    expect(memoryOnly).toContain("Set up Ask Life");
    expect(memoryOnly).toContain('data-open-step="agents">Open AI accounts');
    expect(memoryOnly).not.toContain("Finish Memory AI setup");
    expect(memoryOnly).not.toContain('data-open-step="ai"');

    // Distinct Ask Life unready (Memory ready, Ask Life signed out) routes to AI accounts.
    S.settings = { engine: "claude", sources: ["gmail"] };
    S.app = {
      aiOverview: {
        ...readyOverview,
        askLife: {
          ...readyOverview.askLife,
          status: "Sign in to Claude in AI accounts.",
        },
      },
      phonePaired: true,
      started: true,
    };
    const askLifeUnready = ui().done();
    expect(askLifeUnready).toContain("Set up Ask Life");
    expect(askLifeUnready).toContain('data-open-step="agents">Open AI accounts');
    expect(askLifeUnready).not.toContain("Finish Memory AI setup");
    expect(askLifeUnready).not.toContain('data-open-step="ai"');

    // Explicitly paused Ask Life is not nagged to connect an account, while unset Ask Life still prompts setup.
    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: { configured: "Agents are turned off", effective: "Off" },
        askLife: {
          configured: "Agents are turned off",
          effective: "Off",
          setup: "paused",
          source: "unset",
        },
      },
      phonePaired: true,
      started: true,
    };
    const pairedPausedAskLife = ui().done();
    expect(pairedPausedAskLife).toContain("You’re connected");
    expect(pairedPausedAskLife).toContain("Agents are turned off");
    expect(pairedPausedAskLife).not.toContain("Set up Ask Life");
    expect(pairedPausedAskLife).not.toContain('data-open-step="agents"');

    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: { configured: "Not set up yet", effective: "Off" },
        askLife: {
          configured: "Not set up yet",
          effective: "Off",
          setup: "needed",
          source: "unset",
        },
      },
      phonePaired: true,
      started: true,
    };
    const pairedNeededAskLife = ui().done();
    expect(pairedNeededAskLife).toContain(
      "Connected — a few things still need you"
    );
    expect(pairedNeededAskLife).toContain("Set up Ask Life");
    expect(pairedNeededAskLife).toContain(
      'data-open-step="agents">Open AI accounts'
    );
    expect(pairedNeededAskLife).not.toContain('data-open-step="ai"');
  });

  test("unpaired closing routes proven missing Memory AI to ai, distinguishes quota/outage/unread from setup, and respects paused Ask Life", () => {
    const readyOverview = {
      agents: { configured: "Chosen by you", effective: "Claude" },
      askLife: {
        configured: "Chosen by you",
        effective: "Claude",
        instanceId: "claudeAgent",
        source: "custom",
      },
      at: "2027-01-02T12:00:00Z",
      choicesAt: "2027-01-02T11:59:30Z",
      memory: { engine: "claude", provider: "Claude" },
    };
    S.hasBackup = true;

    // Deliberately deferred AI keeps the combined prompt and routes to AI setup.
    S.settings = { aiDeferred: true, sources: ["gmail"] };
    S.app = { phonePaired: false, started: true };
    S.ints = [];
    const deferredAi = ui().done();
    expect(deferredAi).toContain("Memory and Ask Life need an account.");
    expect(deferredAi).toContain('data-open-step="ai">Set up');

    // Proven missing Memory AI routes directly to the ai step without claiming Ask Life needs an account.
    S.settings = { engine: "claude", sources: ["gmail"] };
    S.app = { aiOverview: readyOverview, phonePaired: false, started: true };
    S.ints = [
      {
        id: "ai",
        openStep: "ai",
        state: "waiting_on_user",
        why: "Sign in to Claude to start memory.",
      },
    ];
    const missingMemory = ui().done();
    expect(missingMemory).toContain("Sign in to Claude to start memory.");
    expect(missingMemory).toContain('data-open-step="ai">Set up');
    expect(missingMemory).not.toContain("data-accounts>Set up");
    expect(missingMemory).not.toContain("Memory and Ask Life need an account.");

    // Confirmed refused Memory key also routes directly to the ai step.
    S.ints = [
      {
        id: "ai",
        openStep: "ai",
        state: "broken",
        why: "OpenRouter no longer accepts your key. Sign in to OpenRouter again on your computer.",
      },
    ];
    const refusedKey = ui().done();
    expect(refusedKey).toContain('data-open-step="ai">Set up');
    expect(refusedKey).not.toContain("data-accounts>Set up");
    expect(refusedKey).not.toContain("Memory and Ask Life need an account.");

    // Quota pause shows the reserve status with Manage (not Set up, not missing-account copy).
    S.app = {
      aiOverview: {
        ...readyOverview,
        memory: {
          engine: "claude",
          isPausedReserve: true,
          provider: "Claude",
          status: "82% used, paused until tomorrow at 02:15",
        },
      },
      phonePaired: false,
      started: true,
    };
    S.ints = [{ id: "ai", state: "working" }];
    const quotaPaused = ui().done();
    expect(quotaPaused).toContain("82% used, paused until tomorrow at 02:15");
    expect(quotaPaused).toContain("data-accounts>Manage");
    expect(quotaPaused).not.toContain("data-accounts>Set up");
    expect(quotaPaused).not.toContain('data-open-step="ai"');
    expect(quotaPaused).not.toContain("Memory and Ask Life need an account.");

    // Generic outage and unread checks show the real status with Check (not Set up).
    S.app = { aiOverview: readyOverview, phonePaired: false, started: true };
    S.ints = [
      {
        id: "ai",
        state: "broken",
        why: "Can't reach api.anthropic.com: no internet, or it is down.",
      },
    ];
    const outage = ui().done();
    expect(outage).toContain(
      "Can't reach api.anthropic.com: no internet, or it is down."
    );
    expect(outage).toContain("data-accounts>Check");
    expect(outage).not.toContain("data-accounts>Set up");
    expect(outage).not.toContain('data-open-step="ai"');
    expect(outage).not.toContain("Memory and Ask Life need an account.");

    S.ints = [
      {
        id: "ai",
        isUnread: true,
        state: "waiting_on_user",
        why: "Life couldn’t check your Claude sign-in. Life will try again.",
      },
    ];
    const unread = ui().done();
    expect(unread).toContain(
      "Life couldn’t check your Claude sign-in. Life will try again."
    );
    expect(unread).toContain("data-accounts>Check");
    expect(unread).not.toContain("data-accounts>Set up");
    expect(unread).not.toContain('data-open-step="ai"');
    expect(unread).not.toContain("Memory and Ask Life need an account.");

    // Explicitly paused Ask Life shows Manage without nagging, while unset Ask Life still offers Set up.
    S.ints = [{ id: "ai", state: "working" }];
    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: { configured: "Agents are turned off", effective: "Off" },
        askLife: {
          configured: "Agents are turned off",
          effective: "Off",
          setup: "paused",
          source: "unset",
        },
      },
      phonePaired: false,
      started: true,
    };
    const pausedAskLife = ui().done();
    expect(pausedAskLife).toContain("Memory is ready. Ask Life is paused.");
    expect(pausedAskLife).toContain("data-accounts>Manage");
    expect(pausedAskLife).not.toContain("data-accounts>Set up");
    expect(pausedAskLife).not.toContain("Memory and Ask Life need an account.");

    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: { configured: "Not set up yet", effective: "Off" },
        askLife: {
          configured: "Not set up yet",
          effective: "Off",
          setup: "needed",
          source: "unset",
        },
      },
      phonePaired: false,
      started: true,
    };
    const neededAskLife = ui().done();
    expect(neededAskLife).toContain("Not set up yet");
    expect(neededAskLife).toContain("data-accounts>Set up");
    expect(neededAskLife).not.toContain('data-open-step="ai"');
    expect(neededAskLife).not.toContain("Memory and Ask Life need an account.");

    // Memory-only routes Ask Life setup to AI accounts with its specific detail.
    S.settings = { engine: "openrouter", sources: ["gmail"] };
    S.app = {
      aiOverview: {
        ...readyOverview,
        agents: {
          configured: "DeepSeek covers memory only",
          effective: "No account",
          hasNoAccount: true,
        },
        askLife: {
          configured: "DeepSeek covers memory only",
          effective: "No account",
          hasNoAccount: true,
          source: "memory_only",
        },
        memory: { engine: "openrouter", provider: "OpenRouter" },
      },
      phonePaired: false,
      started: true,
    };
    const memoryOnly = ui().done();
    expect(memoryOnly).toContain(
      "OpenRouter is set for memory only. Choose an account in AI accounts for Ask Life."
    );
    expect(memoryOnly).toContain("data-accounts>Set up");
    expect(memoryOnly).not.toContain('data-open-step="ai"');

    // Both Memory and Ask Life ready show Connected and ready + Manage.
    S.settings = { engine: "claude", sources: ["gmail"] };
    S.app = { aiOverview: readyOverview, phonePaired: false, started: true };
    const ready = ui().done();
    expect(ready).toContain("Connected and ready.");
    expect(ready).toContain("data-accounts>Manage");
  });

  test("windows-pair-stuck: page reads time out, so a hung Life shows as not answering; the closing screen never auto-closes", () => {
    const run = readFileSync(
      new URL("setup/setup-run.js", import.meta.url),
      "utf-8"
    );
    const page = [
      "setup/setup.js",
      "setup/setup-boot.js",
      "setup/setup-draw.js",
    ]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf-8"))
      .join("\n");
    expect(run).toContain("signal: AbortSignal.timeout(READ_TIMEOUT_MS)");
    expect(page).toContain(
      "Life stopped answering. Right-click the Life icon in the taskbar → Quit Life"
    );
    expect(page).not.toMatch(/setTimeout\(\(\) => \{\s*window\.close\(\)/);
    expect(page).toContain('reportStep("done")');
    // One hung read never holds the others: `/app` lands on its own and checks the phone at once.
    expect(page).toContain("await Promise.all([\n    readApp(),");
    expect(page).not.toContain(
      "const [app, settings, integrations] = await Promise.all"
    );
    // A command stream the page no longer shows is aborted on his own moves and when the tab goes, never when the step
    // changes under it (a backup's key, shown only once, must still arrive).
    expect(page).not.toContain("abortStreamsOutside(step)");
    expect(page).toContain("abortStreamsOutside(S.current)");
    // The tray's "Pair an app…" on a paired install stays on the code: nothing ends the setup before start entered it.
    expect(page).toContain('if (!S.started || stepNow() !== "pair" || S.done)');
    expect(page).toContain('addEventListener("pagehide", () => {');
    expect(page).toContain('abortStreamsOutside("")');
    expect(page).toContain(
      "if (S.unloading === true) {\n    return Promise.resolve({"
    );
    expect(page).toContain(
      "if (S.unloading === true) {\n    return false;\n  }\n  S.markSvg = drawnMark;"
    );
  });
});

describe("agent accounts", () => {
  const row = (over: Record<string, unknown>) => ({
    canAddAccount: false,
    canInstall: false,
    canSignIn: false,
    canSignOut: false,
    canUpdate: false,
    enabled: true,
    instanceId: "alpha",
    label: "Alpha",
    ready: true,
    signedIn: false,
    ...over,
  });

  test("never a step of the first setup; only opened from outside", () => {
    S.explicitStep = "";
    expect(live()).not.toContain("agents");
    S.explicitStep = "agents";
    expect(live()).toContain("agents");
  });

  test("each account offers only what T3 says can be done now", () => {
    AGENTS.rows = [
      row({ canSignIn: true, instanceId: "a" }),
      row({
        account: "someone@example.test",
        canAddAccount: true,
        canSignOut: true,
        canUpdate: true,
        instanceId: "b",
        signedIn: true,
      }),
      row({ enabled: false, instanceId: "c", note: "Turned off" }),
    ];
    const page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-sign-in="a"');
    expect(page).not.toContain('data-agent-sign-in="b"');
    expect(page).toContain("Signed in as someone@example.test");
    expect(page).toContain('data-agent-update="b"');
    expect(page).toContain('data-agent-sign-out="b"');
    expect(page).toContain('data-agent-on="c"');
    expect(page).toContain('data-agent-off="a"');
    expect(page).toContain('data-agent-add-account="b"');
    expect(page).not.toContain('data-agent-add-account="a"');
    expect(stepAnswerOf("agents", { S })).toBe("Done");
  });

  test("Install when T3 says so; Sign out asks once, in the row; T3's line beside a signed-in account", () => {
    AGENTS.rows = [
      row({ canInstall: true, instanceId: "a" }),
      row({
        canSignOut: true,
        instanceId: "b",
        note: "Update failed",
        signedIn: true,
      }),
    ];
    AGENTS.signingOut = undefined;
    let page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-install="a"');
    expect(page).toContain("Update failed");
    expect(page).toContain('data-agent-sign-out="b"');
    expect(page).not.toContain("data-agent-leave");
    AGENTS.signingOut = "b";
    page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-leave="b"');
    expect(page).toContain("data-agent-stay");
    AGENTS.signingOut = undefined;
  });

  test("a running sign-in shows T3's code and asks for what he pastes or types back, escaped", () => {
    AGENTS.rows = [row({ canSignIn: true })];
    AGENTS.signIn = {
      instanceId: "alpha",
      step: {
        fields: [{ label: "API key", name: "apiKey", secret: true }],
        flowId: "f",
        phase: "waiting",
        url: "https://sign-in.example.test/?a=1&b=<2>",
        userCode: "ABCD-1234",
      },
    };
    const page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain("ABCD-1234");
    expect(page).toContain('type="password"');
    expect(page).toContain("data-agent-finish");
    expect(page).toContain("&amp;b=&lt;2&gt;");
    expect(page).not.toContain("data-agent-sign-in");
    AGENTS.signIn = {
      instanceId: "alpha",
      step: { phase: "waiting", terminal: true },
    };
    expect(createStepsUI({ LANGS, S }).agents()).toContain("data-agent-cancel");
    AGENTS.signIn = undefined;
  });

  test("a refusal keeps the agents page's top-level block count constant and hides the empty why wrapper", () => {
    const topBlocks = (html: string) => {
      let depth = 0;
      let count = 0;
      for (const m of html.matchAll(/<(\/?)([a-z0-9-]+)\b[^>]*>/gi)) {
        const closing = m[1] === "/";
        const tag = (m[2] ?? "").toLowerCase();
        if (tag === "input" || tag === "br" || tag === "img" || tag === "hr") {
          continue;
        }
        if (closing) {
          depth -= 1;
        } else {
          if (depth === 0) {
            count += 1;
          }
          depth += 1;
        }
      }
      return count;
    };
    AGENTS.rows = [row({ canSignIn: true })];
    AGENTS.why = "";
    const quiet = createStepsUI({ LANGS, S }).agents();
    expect(quiet).toContain("<div hidden></div>");
    AGENTS.why = "Sign-in refused";
    const refused = createStepsUI({ LANGS, S }).agents();
    expect(refused).not.toContain("<div hidden>");
    expect(refused).toContain("Sign-in refused");
    expect(topBlocks(quiet)).toBe(topBlocks(refused));
    AGENTS.why = "";
  });
});

test('windows-pair-entry (#3742): "Pair an app…" on a paired install stays on the code when the first /app read failed', () => {
  enterPair(null);
  expect(S.pairedAtEntry).toBeUndefined();
  // The first answer only notes the phone already paired: no closing screen, now or on later polls.
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(false);
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(false);
  expect(S.pairedAtEntry).toBe(true);
  // A first setup still ends when the phone pairs.
  enterPair({ phonePaired: false });
  expect(notePhoneOnPairStep({ phonePaired: false, started: true })).toBe(
    false
  );
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(true);
});

const openAddress = (web: object | null, over: object = {}) => {
  Object.assign(S, {
    web,
    webCheck: null,
    webName: "",
    webOwn: false,
    webPassed: [],
    webPhase: "picking",
    webRefused: "",
    webState: "loaded",
    ...over,
  });
  return createStepsUI({ S }).address();
};

test("Windows shows an address as public and picked once, and says so when it can't be read", () => {
  const html = openAddress({ name: "abcdef2345.hostedbyme.app" });
  expect(stepAnswerOf("address", { S })).toBe("Continue");
  expect(html).toContain("public certificate logs");
  expect(html).toContain("connecting Claude and ChatGPT again");
  openAddress(
    { address: "https://abcdef2345.hostedbyme.app", canChange: true },
    { webName: "garden", webOwn: true }
  );
  expect(stepAnswerOf("address", { S })).toBe("Continue");
  S.webCheck = { status: "free" };
  expect(stepAnswerOf("address", { S })).toBe("Use this name");
  const kept = openAddress({
    address: "https://garden.hostedbyme.app",
    expires: "2027-03-01T00:00:00Z",
  });
  expect(kept).toContain("Your Life is online");
  expect(kept).not.toContain("web-name");
  const failed = openAddress(null, { webState: "failed" });
  expect(failed).toContain("Life couldn’t read the address.");
  expect(failed).toContain("data-retry-web");
});

test("a name on its way sits beside the address that works, and only that one can be copied", () => {
  const renaming = openAddress({
    address: "https://abcdef2345.hostedbyme.app",
    canChange: true,
    pendingName: "garden",
  });
  expect(renaming).toContain("Setting up garden.hostedbyme.app");
  expect(renaming).toContain(
    'data-copy-text="https://abcdef2345.hostedbyme.app"'
  );
  // A first name on its way: there is no working address to show or copy yet.
  const first = openAddress({
    address: null,
    name: "abcdef2345",
    pendingName: "garden",
  });
  expect(first).toContain("Setting up garden.hostedbyme.app");
  expect(first).not.toContain("existing address");
  expect(first).not.toContain("data-copy-text");
});

test("D7 Windows progressSteps groups sources and messaging under one dot and hides dots on standalone outside pages", () => {
  S.app = { phonePaired: true, started: true };
  S.ints = [{ id: "ai", state: "working" }];
  S.current = "sources";
  S.explicitStep = "sources";
  // With zero enabled sources, far is omitted; sources and messaging share one progress dot.
  expect(progressSteps()).toEqual(["sources"]);
  // Once a source is connected and no range is saved, progress dots track Apps (grouped) -> History.
  S.ints = [
    { id: "ai", state: "working" },
    { group: "sources", id: "google", state: "working" },
  ];
  expect(progressSteps()).toEqual(["sources", "far"]);
  S.current = "far";
  S.explicitStep = "far";
  S.isAfterSources = true;
  expect(progressSteps()).toEqual(["sources", "far"]);
  // Messaging has the flow's grouped dots and a Back only when Sources led to it.
  S.current = "messaging";
  S.explicitStep = "messaging";
  S.isAfterSources = true;
  expect([progressSteps(), isAlone()]).toEqual([["sources", "far"], false]);
  S.isAfterSources = false;
  expect([progressSteps(), isAlone()]).toEqual([[], true]);
  for (const standalone of ["backup", "langs", "address", "agents"]) {
    S.current = standalone;
    S.explicitStep = standalone;
    expect([progressSteps(), isAlone()]).toEqual([[], true]);
  }
  S.explicitStep = "";
});

test("Windows pre-init external AI entry and Back from pair cannot bypass identity confirmation", () => {
  // Delayed or failed `/app` (`S.app === null`) must ALSO guard YouStep and refuse `init` construction.
  S.app = null;
  S.name = "Sample Person";
  S.ai = "claude";
  S.youConfirmed = false;
  S.current = "ai";
  S.explicitStep = "ai";
  expect(stepNow()).toBe("ai");
  expect(needsIdentity()).toBe(true);
  expect(aiCommand()).toBeNull();

  S.app = { phonePaired: false, started: false };
  // Direct `#<key>&step=ai` before init redirects to YouStep and refuses `init`.
  S.current = "ai";
  S.explicitStep = "ai";
  expect(stepNow()).toBe("ai");
  expect(needsIdentity()).toBe(true);
  expect(aiCommand()).toBeNull();
  // Stepping back from pair to ai before confirming YouStep also lands on YouStep.
  S.explicitStep = "";
  S.current = "ai";
  expect(stepNow()).toBe("ai");
  expect(needsIdentity()).toBe(true);
  // Once YouStep is confirmed, AI opens normally and constructs `init`.
  S.youConfirmed = true;
  expect(stepNow()).toBe("ai");
  expect(aiCommand()?.[0]).toBe("init");
  // Returning users (started: true) open AI directly even when youConfirmed is false.
  S.youConfirmed = false;
  S.app = { phonePaired: true, started: true };
  S.explicitStep = "ai";
  expect(stepNow()).toBe("ai");
  expect(aiCommand()).toEqual(["ai", "claude"]);
  S.explicitStep = "";
});

test("Windows pair step keeps Pair later available even when phonePairProblem is set", () => {
  const prevApp = S.app;
  const prevPaired = S.pairedAtEntry;
  S.app = {
    phonePaired: false,
    phonePairProblem: "Set your custom HTTPS tunnel address before pairing.",
    started: true,
  };
  S.pairedAtEntry = false;
  const html = createStepsUI({
    LANGS,
    S,
    phoneOriginProblem,
  }).pair();
  expect(html).toContain("Set a reachable HTTPS address first");
  expect(html).toContain("data-save-origin");
  expect(html).not.toContain("data-pair-later");
  // Returning "Pair an app" (already paired at entry) still omits "Pair later".
  S.pairedAtEntry = true;
  const returningHtml = createStepsUI({
    LANGS,
    S,
    phoneOriginProblem,
  }).pair();
  expect(returningHtml).toContain("data-save-origin");
  expect(returningHtml).not.toContain("data-pair-later");
  S.app = prevApp;
  S.pairedAtEntry = prevPaired;
});

type SetupActionsFactory = (ctx: Record<string, unknown>) => {
  readWebStatus: () => Promise<void>;
};

const isSetupActionsModule = (
  mod: unknown
): mod is { createSetupActions: SetupActionsFactory } =>
  typeof mod === "object" &&
  mod !== null &&
  "createSetupActions" in mod &&
  typeof mod.createSetupActions === "function";

test("A rename that lands while the page waits shows its new address", async () => {
  const setupActionsMod: unknown = await import("./setup/setup-actions.js");
  if (!isSetupActionsModule(setupActionsMod)) {
    throw new Error("setup-actions.js did not export createSetupActions");
  }
  const { createSetupActions } = setupActionsMod;
  S.web = {
    address: "https://old123.hostedbyme.app",
    canChange: true,
    pendingName: "fresh-name",
  };
  const actions = createSetupActions({
    S,
    codex: { codexLines: () => [] },
    command: () =>
      Promise.resolve({
        code: 0,
        out: JSON.stringify({
          address: "https://fresh-name.hostedbyme.app",
          canChange: false,
          expires: "2027-03-01T00:00:00Z",
          pendingName: null,
        }),
      }),
    draw: () => undefined,
    finish: () => undefined,
    go: () => undefined,
    isFinished: () => false,
    json: (text: string): unknown => JSON.parse(text),
    readState: () => Promise.resolve(),
  });
  await actions.readWebStatus();
  expect(S.web).toHaveProperty("address", "https://fresh-name.hostedbyme.app");
  expect(createStepsUI({ S }).address()).toContain("Your Life is online");
});

test("A picked name ticks each stage as it passes, and his earlier pick is asked for by its name", async () => {
  const asked: string[][] = [];
  const drawn: string[] = [];
  const { answerAddress } = createAddressActions({
    S,
    command: (args: string[], _: unknown, onLine?: (line: string) => void) => {
      asked.push(args);
      if (args[1] === "status") {
        return Promise.resolve({ code: 0, out: '{"proof":"waiting"}' });
      }
      onLine?.('{"stage":"name"}');
      onLine?.('{"stage":"certificate"}');
      onLine?.('{"error":"no answer yet"}');
      return Promise.resolve({ code: 1, out: "" });
    },
    draw: () => {
      drawn.push(createStepsUI({ S }).address());
    },
    json: (text: string): unknown => JSON.parse(text),
    leave: () => undefined,
  });
  openAddress({ customPick: "garden", name: "garden.hostedbyme.app" });
  await answerAddress();
  expect(asked[0]).toEqual(["web-address", "pick", "garden"]);
  expect(drawn[0]).toContain("Making it yours");
  expect(
    drawn.slice(0, 3).map((html) => html.split('<li class="done">').length - 1)
  ).toEqual([0, 1, 2]);
  expect(drawn.at(-1)).toContain("It finishes by itself");
});

test("Windows setup separates identity from power and option lists use role=radiogroup", async () => {
  const prev = {
    folders: S.folders,
    ints: S.ints,
  };
  try {
    expect(createStepsUI({ S }).identity()).not.toContain("data-never-sleep");
    S.folders = [
      { name: "OneDrive", path: "C:\\Users\\test\\OneDrive" },
      { name: "Google Drive", path: "C:\\Users\\test\\Google Drive" },
    ];
    const backupHtml = createStepsUI({
      S,
      provider: () => "OneDrive",
    }).backup();
    expect(backupHtml).toContain('<div class="opts" role="radiogroup"');
    expect(backupHtml).toContain('role="radio"');

    const farHtml = createStepsUI({
      S,
      aiIntegration: () => ({
        howFarBack: {
          choices: [
            { from: "2026-12-01", hours: 2, label: "1 month" },
            { from: "2026-06-01", hours: 10, label: "6 months" },
          ],
        },
        name: "Claude",
      }),
      hasEnabledSources: () => true,
      picked: () => ({ from: "2026-12-01" }),
    }).far();
    expect(farHtml).toContain('<div class="opts" role="radiogroup"');
    expect(farHtml).toContain('role="radio"');

    const css = await Bun.file(
      new URL("setup/setup.css", import.meta.url)
    ).text();
    expect(css).toContain(
      'font-family: "Segoe UI", system-ui, -apple-system, sans-serif;'
    );
    expect(css).toMatch(
      /h1,\s*h2,\s*\.q,\s*\.count\s*\{\s*font-family:\s*var\(--sans\);/u
    );
    expect(css).toContain("light-dark(var(--paper), var(--fg))");
    for (const selector of [
      ".go:hover",
      ".go:active",
      ".back:hover",
      ".back:active",
      ".chip:hover",
      ".chip:active",
      ".opt:hover",
      ".opt:active",
      ".val:hover",
      ".val:active",
      "button.irow:hover",
      "button.irow:active",
      ".play:hover",
      ".play:active",
    ]) {
      expect(css).toContain(selector);
    }
  } finally {
    S.folders = prev.folders;
    S.ints = prev.ints;
  }
});

describe("Windows onboarding V2 surfaces", () => {
  test("identity shows optional email directly, tucks phone behind disclosure, and keeps privacy visible", () => {
    Object.assign(S, {
      computer: { suggestedName: "Avery Sample" },
      email: "",
      name: "Avery Sample",
      phone: "",
    });
    const html = createStepsUI({ S }).identity();
    expect(html).toContain('<label for="email">Email (optional)</label>');
    expect(html).toContain("<summary>Add phone number (optional)</summary>");
    expect(html).not.toContain('<details class="more-opts" open>');
    expect(html).toContain(
      "Life uses your name, email and phone to know which messages and mail are yours."
    );
    // Privacy line sits outside <details>.
    expect(
      html.indexOf("Life uses your name, email and phone")
    ).toBeGreaterThan(html.indexOf("</details>"));
  });

  test("backup empty state shows cloud logos, Check again, and skip-only footer", () => {
    Object.assign(S, {
      backupKey: null,
      checkedFolders: true,
      checkingFolders: false,
      folders: [],
      hasBackup: false,
      settings: {},
    });
    const html = createStepsUI({ S, provider: () => "your cloud" }).backup();
    expect(html).toContain("No cloud folder found yet.");
    expect(html).toContain("/marks/networks/onedrive.svg");
    expect(html).toContain("/marks/networks/google-drive.svg");
    expect(html).toContain("data-refresh-folders");
    expect(html).toContain("Only a locked copy goes there, never its key.");
    expect(stepAnswerOf("backup", { S, sources: () => [] })).toBeNull();

    // Once a folder exists, the primary action returns.
    S.folders = [{ name: "OneDrive", path: "C:\\Users\\demo\\OneDrive" }];
    expect(stepAnswerOf("backup", { S, sources: () => [] })).toBe(
      "Back up here"
    );
  });

  test("Google incomplete sign-in surfaces honest outcome, prefills email, and connectAll verifies real state", async () => {
    const integrations = [
      {
        group: "sources",
        id: "google",
        name: "Google",
        privacy: "Local tokens only.",
        state: "waiting_on_user",
      },
    ];
    Object.assign(S, {
      email: "avery@example.com",
      extraGoogle: "",
      ints: integrations,
      picked: { google: true },
      rowWhy: {},
    });
    const ui = createStepsUI({
      S,
      integrationWithId: (id: string) => integrations.find((x) => x.id === id),
      sources: () => integrations,
    });
    const waitingHtml = ui.sources();
    expect(waitingHtml).toContain("/marks/networks/google.svg");
    expect(waitingHtml).toContain(
      "Sign-in didn’t finish. Try again with this account or choose another."
    );
    expect(waitingHtml).toContain('value="avery@example.com"');
    expect(waitingHtml).toContain("data-add-google>Try again");
    expect(waitingHtml).toContain("You approve each send.");

    // connectAll awaits readState and surfaces incomplete Google sign-in if state stays waiting_on_user.
    S.ints = [
      {
        group: "sources",
        id: "google",
        name: "Google",
        state: "off",
      },
    ];
    S.picked = { google: true };
    const rowWhy: Record<string, string | undefined> = {};
    S.rowWhy = rowWhy;
    const actions = createSetupActions({
      S,
      codex: { codexLines: () => [] },
      command: () => Promise.resolve({ code: 0, out: "" }),
      draw: () => undefined,
      finish: () => undefined,
      go: () => undefined,
      isFinished: () => false,
      json: (t: string): unknown => JSON.parse(t),
      leaveKey: () => undefined,
      readApp: () => Promise.resolve(),
      readState: () => {
        S.ints = [
          {
            group: "sources",
            id: "google",
            name: "Google",
            state: "waiting_on_user",
          },
        ];
        return Promise.resolve();
      },
    });
    await actions.connectAll();
    expect(rowWhy.google).toContain("Sign-in didn’t finish.");
    await actions.connectAnotherGoogle(undefined);
    expect(rowWhy.google).toContain("Enter a Google email");
    expect(googleSignInWhy("This build has no Google client")).toContain(
      "isn’t available in this build"
    );
  });

  test("AI provider marks stay intact and pair instructions are phone-neutral", () => {
    Object.assign(S, {
      app: { started: true },
      code: "DEMO42",
      link: "life://pair?code=DEMO42",
      pairSince: 1000,
      pairedAtEntry: false,
    });
    const ui = createStepsUI({
      S,
      aiIntegration: () => undefined,
      aiPicks: () => [
        { id: "claude", line: "Claude line", name: "Claude" },
        { id: "codex", line: "Codex line", name: "ChatGPT (Codex)" },
        { id: "openrouter", line: "OR line", name: "OpenRouter" },
      ],
      phoneOriginProblem: () => "",
    });
    const aiHtml = ui.ai();
    expect(aiHtml).toContain("/marks/providers/claude.svg");
    expect(aiHtml).toContain("/marks/providers/openai.svg");
    expect(aiHtml).toContain("/marks/providers/openrouter.svg");

    S.aiInterrupted = "openrouter";
    expect(ui.ai()).toContain("OpenRouter sign-in was interrupted");
    S.aiInterrupted = "";

    const pairHtml = ui.pair();
    expect(pairHtml).toContain("Scan this code with Life on your phone.");
    expect(pairHtml).toContain("Need the phone app?");
    expect(pairHtml).not.toContain("Need the iPhone app?");
    expect(pairHtml).not.toContain("Open Life on your iPhone");
  });
});

describe("Windows onboarding handoff (revision 3)", () => {
  const renderSteps = () =>
    createStepsUI({
      S,
      aiIntegration,
      aiPicks: () => [
        { id: "claude", line: "Claude line", name: "Claude" },
        { id: "openrouter", line: "OR line", name: "OpenRouter" },
      ],
      hasEnabledSources,
      integrationWithId,
      phoneOriginProblem,
      picked,
      provider: () => "OneDrive",
      sources,
    });

  test("history eligibility requires ready Memory AI, readable connected input (including messaging, never checked boxes), and no picked range", () => {
    S.app = { phonePaired: false, started: true };
    S.settings = { aiDeferred: false };
    S.ints = [
      { id: "ai", state: "working" },
      { group: "sources", id: "google", state: "off" },
    ];
    // Checked box alone is never a connection.
    S.picked = { google: true };
    expect(hasEnabledSources()).toBe(false);
    expect(isHistoryEligible()).toBe(false);

    // Broken or waiting_on_user source is not readable connected input.
    S.ints = [
      { id: "ai", state: "working" },
      { group: "sources", id: "google", state: "broken" },
      { group: "messaging", id: "network:telegram", state: "waiting_on_user" },
    ];
    expect(hasEnabledSources()).toBe(false);
    expect(isHistoryEligible()).toBe(false);

    // Chat-only connected messaging counts as readable input.
    S.ints = [
      { id: "ai", state: "working" },
      {
        group: "messaging",
        holds: "42 chats",
        id: "network:telegram",
        name: "Telegram",
        state: "working",
      },
    ];
    expect(hasEnabledSources()).toBe(true);
    expect(isHistoryEligible()).toBe(true);

    // Deferred AI blocks History entry even with connected input.
    S.settings = { aiDeferred: true };
    expect(isHistoryEligible()).toBe(false);

    // Explicit AI re-enablement with usable input returns to History.
    S.settings = { aiDeferred: false };
    S.explicitStep = "ai";
    S.current = "ai";
    expect(nextStep()).toBe("far");
  });

  test("paid history choices require explicit selection and a valid current USD estimate, and never promise ready tonight", () => {
    S.app = { started: true };
    S.settings = { engine: "openrouter" };
    S.far = null;
    S.ints = [
      {
        howFarBack: {
          choices: [
            {
              from: "2026-09-29",
              hours: 3,
              label: "3 months",
              pick: true,
              usd: 4.2,
            },
            { from: "2025-12-29", hours: 10, label: "1 year" },
          ],
        },
        id: "ai",
        name: "OpenRouter",
        state: "working",
      },
      {
        group: "messaging",
        holds: "12 chats",
        id: "network:whatsapp",
        name: "WhatsApp",
        state: "working",
      },
    ];
    // No auto-selection on paid engine.
    expect(picked()).toBeNull();
    // Selecting a choice missing its USD estimate is refused.
    S.far = "2025-12-29";
    expect(picked()).toBeNull();
    // Selecting a choice with a valid current USD estimate succeeds.
    S.far = "2026-09-29";
    expect(picked()?.from).toBe("2026-09-29");

    const html = renderSteps().far();
    expect(html).toContain("WhatsApp");
    expect(html).toContain("12 chats");
    expect(html).toContain("Estimate unavailable");
    expect(html).toContain("while this PC is awake");
    expect(html).toContain("Normal sleep stays on");
    expect(html).not.toContain("ready tonight");
  });

  test("sources always offers Set up later, backup explains manual custody + sleep note + phone Settings skip, and unfinished provider sign-in does not repeat init", () => {
    S.app = { phonePaired: false, started: true };
    S.settings = { aiDeferred: false, engine: "claude" };
    S.ints = [
      { id: "ai", state: "waiting_on_user" },
      { group: "sources", id: "google", name: "Google", state: "off" },
    ];
    const stepsUi = renderSteps();
    const aiHtml = stepsUi.ai();
    expect(aiHtml).toContain("data-ai-unfinished");
    expect(aiHtml).toContain('data-resume-ai="claude"');
    expect(aiHtml).toContain("data-skip");

    const sourcesHtml = stepsUi.sources();
    expect(sourcesHtml).toContain("data-skip-sources");
    expect(sourcesHtml).toContain("Set up later");

    S.folders = [{ name: "OneDrive", path: "C:\\Users\\demo\\OneDrive" }];
    const backupHtml = stepsUi.backup();
    expect(backupHtml).toContain("while this PC is awake");
    expect(backupHtml).toContain("on your phone after pairing");
    expect(backupHtml).not.toContain("The first backup runs overnight");

    S.backupKey = "TEST-KEY-VALUE";
    const keyHtml = stepsUi.backup();
    expect(keyHtml).toContain("outside this PC and outside your backup folder");
    expect(keyHtml).toContain("TEST-KEY-VALUE");
    S.backupKey = null;

    // Pending key beats lit backup in closing screen.
    S.app = { backupKeyUnsaved: true, phonePaired: false, started: true };
    S.hasBackup = true;
    const doneHtml = stepsUi.done();
    expect(doneHtml).toContain("Recovery key needs saving.");
    expect(doneHtml).not.toContain("Encrypted backup is verified.");
  });

  test("pre-init records durable cursor 'computer_screen' before dispatching init, and backup auto-skips only on confirmed empty folders in first run", async () => {
    const events: string[] = [];
    const fakeState = {
      ...structuredClone(S),
      ai: null,
      app: { phonePaired: false, started: false },
      confirmedDraft: { email: "", name: "Sample Person", phone: "" },
      current: "ai",
      explicitStep: "",
      flows: {},
      folders: [],
      name: "Sample Person",
      needsAI: false,
      settings: {},
      youConfirmed: true,
    };
    Object.assign(S, fakeState);
    const actions = createSetupActions({
      S,
      codex: { codexLines: () => [] },
      command: (args: string[]) => {
        events.push(`cmd:${args[0]}`);
        if (args[0] === "init") {
          return Promise.resolve({ code: 1, error: "disk full", out: "" });
        }
        if (args[0] === "backup" && args[1] === "folders") {
          return Promise.resolve({ code: 0, out: "[]" });
        }
        return Promise.resolve({ code: 0, out: "" });
      },
      draw: () => undefined,
      finish: () => events.push("finish"),
      go: (by: number) => events.push(`go:${by}`),
      isFinished: () => false,
      json: (text: string): unknown => {
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      },
      leaveKey: () => undefined,
      readApp: () => Promise.resolve(),
      readState: () => Promise.resolve(),
      saveCursor: (step: string | null) => {
        events.push(`cursor:${String(step)}`);
        return Promise.resolve(true);
      },
    });
    // Pre-init cursor is written BEFORE init is dispatched, even when init fails.
    await actions.deferAi();
    expect(events.slice(0, 2)).toEqual(["cursor:computer_screen", "cmd:init"]);

    // First-run backup auto-skips on confirmed absence of cloud folders.
    events.length = 0;
    S.app = { phonePaired: false, started: true };
    S.current = "backup";
    S.explicitStep = "";
    S.recoveringKey = false;
    S.backupKey = null;
    await actions.readFolders();
    expect(events).toEqual(["cmd:backup", "go:1"]);

    // Standalone Settings backup keeps empty state instead of auto-skipping.
    events.length = 0;
    S.explicitStep = "backup";
    await actions.readFolders();
    expect(events).toEqual(["cmd:backup"]);

    expect(progressDotKeyOf("messaging")).toBe("sources");
    expect(skipAppsDestination()).toBeNull();
  });
});
