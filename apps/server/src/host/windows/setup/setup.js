// Setup's page on Windows: the Mac's setup window (apps/mac/Sources/LifeApp/SetupWindow.swift), step by step, as the
// approved design draws it (docs/design/2026-11-28-onboarding). It reads the state again every 3 seconds and runs setup's
// helper commands through the supervisor (`POST /run`, allowlisted there): a step whose answer is known is skipped, and every
// answer is one command, one settings write or one page in his browser.

import { json, readJson, runCommand } from "./setup-run.js";
import {
  AI_PICKS,
  aiCommand,
  aiIntegration,
  creditsDone,
  ELEVEN_KEYS,
  FAR,
  hasEnabledSources,
  integrationWithId,
  LANGS,
  live,
  memoryLanguage,
  OPENROUTER_CREDITS,
  phoneOriginProblem,
  picked,
  provider,
  S,
  sources,
  stepAt,
  stepNow,
} from "./setup-state.js";
import { createStepsUI, runFlowSteps, stepAnswerOf } from "./setup-steps.js";

// MARK: - The supervisor
/** A helper command (`runCommand`); a page it opened in his browser (`open: <url>`) is drawn at once: the supervisor
 * opened it there, and the step says so. */
const command = (args, input, onLine) =>
  runCommand(args, input, (line) => {
    if (line.startsWith("open: ")) {
      S.openedUrl = line.slice(6).trim();
      draw();
    }
    onLine?.(line);
  });
/** The whole state a fresh look gives: what `life app` and `life settings` answer (`/app`, `/settings`: read in the page's
 * own process), and the integrations. */
async function readState() {
  const [app, settings, integrations] = await Promise.all([
    readJson("/app"),
    readJson("/settings"),
    readJson("/integrations"),
  ]);
  if (app) {
    S.app = app;
    if (app.owner) {
      if (!S.name && app.owner.name) {
        S.name = app.owner.name;
      }
      if (!S.email && app.owner.email) {
        S.email = app.owner.email;
      }
      if (!S.phone && app.owner.phone) {
        S.phone = app.owner.phone;
      }
    }
  }
  if (settings) {
    S.settings = settings;
    S.hasBackup = S.settings.backup !== undefined;
  }
  if (integrations) {
    S.ints = integrations;
  }
  watchPhone();
}

function go(by) {
  const all = live();
  const at = Math.max(0, Math.min(all.length - 1, stepAt() + by));
  S.current = all[at] ?? "phone";
  S.explicitStep = "";
  sessionStorage.removeItem("explicitStep");
  sessionStorage.setItem("step", S.current);
  if (S.current === "phone") {
    enterPhone();
  }
  if (S.current === "backup") {
    readFolders();
  }
  draw();
}

// MARK: - Drawing

const STEPS_UI = createStepsUI({
  AI_PICKS,
  aiIntegration,
  hasEnabledSources,
  integrationWithId,
  LANGS,
  phoneOriginProblem,
  picked,
  provider,
  S,
  sources,
});
/** The one cream answer at the foot, or none while the step has nothing to answer. */
const answer = () =>
  stepAnswerOf(stepNow(), {
    aiIntegration,
    FAR,
    hasEnabledSources,
    picked,
    S,
    sources,
  });
/** What the page shows: the step, Back, the dots and the one answer. */
function draw() {
  const now = snapshot();
  if (now === S.drawn) {
    return;
  }
  S.drawn = now;
  /** @type {HTMLElement} */
  const body = document.getElementById("body");
  body.innerHTML = STEPS_UI[stepNow()]();
  const dots = document.getElementById("dots");
  const all = live();
  dots.innerHTML = all
    .map((_step, i) => `<i class="${i === stepAt() ? "on" : ""}"></i>`)
    .join("");
  /** @type {HTMLButtonElement} */
  const back = document.getElementById("back");
  back.hidden = stepAt() <= 0;
  /** @type {HTMLButtonElement} */
  const goButton = document.getElementById("go");
  const label = answer();
  goButton.hidden = !label;
  goButton.textContent = label ?? "";
  goButton.disabled = false;
  const drawnMark = body.querySelector(".mark");
  if (drawnMark) {
    drawnMark.innerHTML = S.markSvg;
  }
  wire();
  if (stepNow() === "phone" && S.link && !phoneOriginProblem()) {
    showQR();
  }
}
/** The state as one string: what a redraw depends on, so a poll that changed nothing keeps his focus and his scroll. */
function snapshot() {
  return JSON.stringify(S, (key, value) =>
    key === "drawn" || typeof value === "function" ? undefined : value
  );
}
/** Every control of the step it draws: each a tap on one command or one answer. */
function wire() {
  const body = document.getElementById("body");
  /** @type {NodeListOf<HTMLElement>} */
  const all = body.querySelectorAll(
    "[data-add-google],[data-ai],[data-bk],[data-code],[data-copy],[data-eleven],[data-far],[data-lang],[data-retry],[data-save],[data-save-origin],[data-skip],[data-src]"
  );
  for (const el of all) {
    el.onclick = () => tap(el);
  }
  const syncGo = () => {
    /** @type {HTMLButtonElement | null} */
    const goButton = document.getElementById("go");
    if (!goButton) {
      return;
    }
    const label = answer();
    goButton.hidden = !label;
    goButton.textContent = label ?? "";
  };
  /** @type {HTMLInputElement} */
  const name = body.querySelector("#name");
  if (name) {
    name.oninput = () => {
      S.name = name.value;
      syncGo();
    };
  }
  /** @type {HTMLInputElement} */
  const email = body.querySelector("#email");
  if (email) {
    email.oninput = () => {
      S.email = email.value;
    };
  }
  /** @type {HTMLInputElement} */
  const phone = body.querySelector("#phone");
  if (phone) {
    phone.oninput = () => {
      S.phone = phone.value;
      syncGo();
    };
    phone.onblur = () => draw();
  }
  /** @type {HTMLInputElement} */
  const extraGoogle = body.querySelector("#extra-google");
  if (extraGoogle) {
    extraGoogle.oninput = () => {
      S.extraGoogle = extraGoogle.value;
    };
  }
  /** @type {HTMLInputElement} */
  const eleven = body.querySelector("#eleven");
  if (eleven) {
    eleven.oninput = () => {
      S.elevenKey = eleven.value;
    };
  }
  /** @type {HTMLInputElement} */
  const origin = body.querySelector("#origin");
  if (origin) {
    origin.oninput = () => {
      S.origin = origin.value;
    };
  }
}

function tap(el) {
  if (el.dataset.addGoogle !== undefined) {
    connectAnotherGoogle();
  } else if (el.dataset.ai) {
    pickAI(el.dataset.ai);
  } else if (el.dataset.bk) {
    S.folder = S.folders.find((f) => f.path === el.dataset.bk) ?? null;
    draw();
  } else if (el.dataset.code !== undefined) {
    showCode();
  } else if (el.dataset.copy !== undefined) {
    navigator.clipboard.writeText(S.backupKey ?? "");
  } else if (el.dataset.eleven !== undefined) {
    startVoiceFlow();
  } else if (el.dataset.far) {
    S.far = el.dataset.far;
    draw();
  } else if (el.dataset.lang) {
    if (
      S.langs[el.dataset.lang] &&
      Object.values(S.langs).filter(Boolean).length === 1
    ) {
      return;
    }
    S.langs[el.dataset.lang] = !S.langs[el.dataset.lang];
    draw();
  } else if (el.dataset.retry) {
    runFlow(el.dataset.retry);
  } else if (el.dataset.save !== undefined) {
    saveElevenKey();
  } else if (el.dataset.saveOrigin !== undefined) {
    saveOrigin();
  } else if (el.dataset.skip !== undefined) {
    go(1);
  } else if (el.dataset.src) {
    toggleSource(el.dataset.src);
  }
}

// MARK: - The steps' answers

document.addEventListener("click", (event) => {
  const el = event.target;
  if (!(el instanceof HTMLElement)) {
    return;
  }
  if (el.id === "go") {
    event.preventDefault();
    answered();
  } else if (el.id === "back") {
    event.preventDefault();
    go(-1);
  }
});
/** The foot's one answer, by the step it is on. */
async function answered() {
  const id = stepNow();
  switch (id) {
    case "ai":
      go(1);
      return;
    case "backup":
      if (S.backupKey) {
        S.backupKey = null;
        go(1);
        return;
      }
      await startBackup();
      return;
    case "computer":
      go(1);
      return;
    case "far":
      if (!hasEnabledSources()) {
        go(1);
        return;
      }
      await readFrom();
      return;
    case "langs":
      await startVoice();
      return;
    case "sources": {
      const fresh = sources().filter(
        (x) => S.picked[x.id] && x.state === "off"
      );
      if (fresh.length > 0) {
        await connectAll();
      } else {
        go(1);
      }
      return;
    }
    case "you":
      go(1);
      return;
    default:
  }
}
/** A ticked source's row, only while it is off: a row that is on shows ticked and stays. */
function toggleSource(id) {
  const x = integrationWithId(id);
  if (x?.state !== "off") {
    return;
  }
  S.picked[id] = !S.picked[id];
  draw();
}
/** "Connect": Google's consent first, then every other ticked row becomes a source the helper reads. */
async function connectAll() {
  const on = sources().filter((x) => S.picked[x.id] && x.state === "off");
  const added = [];
  for (const x of on) {
    if (x.id === "google") {
      const email = S.email.trim();
      if (!email) {
        S.rowWhy.google = "Life needs your email address to sign in to Google.";
        continue;
      }
      const signedIn = await command(["connect-google", email]);
      if (signedIn.code !== 0) {
        S.rowWhy.google = signedIn.error;
        continue;
      }
      S.rowWhy.google = undefined;
      // `connect-google` already enabled gmail, appointmentsCalendar and todoList.
    } else if (x.id.startsWith("source:")) {
      added.push(x.id.slice("source:".length));
    }
  }
  if (added.length > 0) {
    await writeSetting("sources", [
      ...(S.settings.sources ?? []),
      ...added.filter((a) => !(S.settings.sources ?? []).includes(a)),
    ]);
  }
  await readState();
  draw();
}
/** Signs in one more Google account after the first is connected. */
async function connectAnotherGoogle() {
  const address = S.extraGoogle.trim();
  if (!address.includes("@")) {
    S.rowWhy.google = "Enter a Google email address to connect.";
    draw();
    return;
  }
  const signedIn = await command(["connect-google", address]);
  if (signedIn.code !== 0) {
    S.rowWhy.google = signedIn.error || "Google sign-in didn't finish.";
    draw();
    return;
  }
  S.rowWhy.google = undefined;
  S.extraGoogle = "";
  await readState();
  draw();
}
/** One setting changed through the helper's gate, which keeps its defaults; what it said when it refused is kept for the step that asked. */
async function writeSetting(key, value) {
  const wrote = await command([
    "settings",
    "set",
    key,
    JSON.stringify(value),
    "--setup",
  ]);
  await readState();
  if (wrote.code !== 0) {
    S.saveWhy = wrote.error
      ? `Life couldn't save that: ${wrote.error}`
      : "Life couldn't save that.";
    return false;
  }
  S.saveWhy = "";
  return true;
}
/** "How far back" answered: the day he picked goes into the settings, which the night reads from there on. */
async function readFrom() {
  const from = picked()?.from;
  if (!from) {
    return;
  }
  if (!(await writeSetting("backfillFrom", from))) {
    draw();
    return;
  }
  go(1);
}

async function startVoice() {
  S.saveWhy = "";
  const saved = await command([
    "setup-languages",
    JSON.stringify(Object.keys(S.langs).filter((name) => S.langs[name])),
  ]);
  if (saved.code !== 0) {
    S.saveWhy = saved.error || "Life could not save that.";
    draw();
    return;
  }
  const listed = S.settings.sources ?? [];
  if (
    !(
      listed.includes("voice") ||
      (await writeSetting("sources", [...listed, "voice"]))
    )
  ) {
    draw();
    return;
  }
  go(1);
}
/** Where a cloud copy could go (`backup folders`), the first one picked. */
async function readFolders() {
  const out = await command(["backup", "folders"]);
  S.folders = out.code === 0 ? (json(out.out) ?? []) : [];
  if (!S.folder) {
    S.folder = S.folders[0] ?? null;
  }
  draw();
}
/** "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it. */
async function startBackup() {
  if (!S.folder) {
    go(1);
    return;
  }
  const made = await command(["backup", "start", S.folder.path]);
  if (made.code !== 0) {
    S.saveWhy = made.error || "Life couldn't make its copy there.";
    draw();
    return;
  }
  S.saveWhy = "";
  S.backupKey = made.out.trim();
  S.hasBackup = true;
  draw();
}

// MARK: - The flows (lines that tick themselves)
/** Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again. */
async function runFlow(id) {
  await runFlowSteps(S.flows[id], {
    before:
      id === "ai" && S.needsAI
        ? async () => {
            const args = aiCommand();
            const begun = args ? await command(args) : { code: -1, error: "" };
            if (begun.code !== 0) {
              return begun.error || "Life couldn't start on this PC.";
            }
            S.needsAI = false;
            await readState();
            return "";
          }
        : undefined,
    draw,
    onStartLine: () => {
      S.openedUrl = "";
    },
  });
}
/** Opens `page` in his browser: a flow's sign-in or payment, where his passwords and 1Password are. */
function openPage(page) {
  S.openedUrl = page;
  window.open(page, "_blank", "noreferrer");
}
/** Waits for `test` to hold, reading again every 3 seconds: the credits' balance, then DeepSeek's first word. */
async function waitFor(test, seconds) {
  for (let waited = 0; waited < seconds; waited += 3) {
    await readState();
    if (test()) {
      return true;
    }
    await new Promise((done) => setTimeout(done, 3000));
  }
  return false;
}
function aiLines(choice) {
  if (choice === "codex") {
    return [
      {
        fix: "Try again",
        run: async () => (await command(["sign-in", "codex"])).code === 0,
        t: "Sign in to ChatGPT for agents and memory",
        wait: "Waiting for both sign-ins…",
        why: "Codex couldn’t confirm both sign-ins.",
      },
    ];
  }
  return providerLines(choice);
}
function providerLines(choice) {
  const lines = [];
  if (choice !== "openrouter") {
    lines.push({
      fix: "Try again",
      run: async () => {
        const installed = await command(
          ["sign-in", "claude", "install"],
          undefined,
          (line) => {
            if (line === "installing") {
              lines[0].t = "Install Claude Code";
              lines[0].wait = "Installing…";
              draw();
            }
          }
        );
        return installed.code === 0;
      },
      t: "Claude Code, found on this PC",
      wait: "Checking…",
      why: "Claude Code didn't install.",
    });
    lines.push({
      fix: "Try again",
      run: async () => (await command(["sign-in", "claude"])).code === 0,
      t: "Sign in to Claude",
      wait: "Waiting for you to sign in…",
      why: "You didn't finish signing in to Claude.",
    });
  }
  if (choice !== "claude") {
    lines.push({
      fix: "Try again",
      run: async () => (await command(["sign-in", "openrouter"])).code === 0,
      t: "Sign in to OpenRouter, or make an account",
      wait: "Waiting for you to allow Life…",
      why: "You didn't allow Life on OpenRouter.",
    });
    lines.push({
      fix: "Open the payment again",
      run: async () => {
        openPage(OPENROUTER_CREDITS);
        return await waitFor(creditsDone, 600);
      },
      t: "Add $10 of credits to start",
      wait: "Waiting for your credits…",
      why: "No credits yet: the payment didn't go through.",
    });
    lines.push({
      fix: "Try again",
      run: () => waitFor(() => aiIntegration()?.state === "working", 120),
      t: "A first word with DeepSeek",
      wait: "Asking…",
      why: "DeepSeek didn't answer yet.",
    });
  }
  return lines;
}
/** He picked how Life thinks: the flow's lines, then the command it starts with. A tap while the flow runs changes nothing. */
function pickAI(choice) {
  if (S.flows.ai?.running === true) {
    return;
  }
  S.ai = choice;
  S.needsAI = true;
  S.flows.ai = {
    at: 0,
    done: false,
    lines: aiLines(choice),
    running: false,
    why: "",
  };
  runFlow("ai");
}
/** "Set up ElevenLabs": their API keys page in his browser, then the field where he pastes his key. */
function startVoiceFlow() {
  S.flows.voice = {
    at: 0,
    done: false,
    lines: [
      {
        run: () => {
          openPage(ELEVEN_KEYS);
          return true;
        },
        t: "Sign in to ElevenLabs, or make an account",
        wait: "Waiting for you…",
        why: "The page closed before you signed in.",
      },
    ],
    running: false,
    why: "",
  };
  runFlow("voice");
}
/** The Save chip under the key field: voice keeps the key (`voice key elevenLabsKey`, on stdin, never an argument). */
async function saveElevenKey() {
  const saved = await command(["voice", "key", "elevenLabsKey"], S.elevenKey);
  if (saved.code !== 0) {
    S.elevenWhy = saved.error || "That key didn't work.";
    draw();
    return;
  }
  S.elevenWhy = "";
  S.elevenKey = "";
  await readVoiceKey();
  draw();
}
/** What voice says of itself (`life voice status`): its ElevenLabs key is set when it says so. */
async function readVoiceKey() {
  const out = await command(["voice", "status"]);
  S.voiceKeySet = json(out.out)?.elevenLabsKey === true;
  if (S.voiceKeySet) {
    S.flows.voiceDone = {
      at: 2,
      done: true,
      lines: [
        { t: "Sign in to ElevenLabs, or make an account", wait: "" },
        { t: "Paste your key here", wait: "" },
      ],
      running: false,
      why: "",
    };
  }
}

// MARK: - His phone
/** Validates and saves a remote HTTPS connector origin so the phone QR becomes reachable. */
async function saveOrigin() {
  const raw = S.origin.trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    S.originWhy =
      "Enter a full https:// address, like https://life.example.com.";
    draw();
    return;
  }
  if (parsed.protocol !== "https:") {
    S.originWhy =
      "Use a reachable https:// address (not http:// or 127.0.0.1).";
    draw();
    return;
  }
  S.originWhy = "";
  const out = await command([
    "settings",
    "set",
    "connector.origin",
    JSON.stringify(parsed.origin),
    "--setup",
  ]);
  if (out.code !== 0) {
    S.originWhy = out.error || "Life couldn't save that address.";
    draw();
    return;
  }
  S.origin = parsed.origin;
  await readState();
  draw();
}

function enterPhone() {
  S.pairedAtEntry = S.app?.phonePaired === true;
  S.paired = false;
  S.link = "";
  S.code = "";
  S.saveWhy = "";
  S.originWhy = "";
  S.origin = S.settings?.connector?.origin ?? "";
  draw();
}
/** A fresh pairing link (`pair --link`) on his tap: its QR, the code in it, and gone after its 5 minutes. */
async function showCode() {
  const problem = phoneOriginProblem();
  if (problem) {
    S.saveWhy = problem;
    draw();
    return;
  }
  const out = await command(["pair", "--link"]);
  const link = out.out.trim();
  if (out.code !== 0 || !link) {
    S.saveWhy = out.error || "Life couldn't make a code.";
    draw();
    return;
  }
  S.saveWhy = "";
  S.link = link;
  S.code = new URL(link).searchParams.get("code") ?? "";
  draw();
  clearTimeout(S.codeTimer);
  S.codeTimer = setTimeout(hideCode, 300_000);
}

function hideCode() {
  clearTimeout(S.codeTimer);
  S.link = "";
  S.code = "";
  draw();
}
/** The QR itself, drawn by the page's own server (`GET /qr`, behind the key): creams between the squares. */
async function showQR() {
  /** @type {HTMLElement | null} */
  const box = document.getElementById("qr");
  if (!box || box.firstChild) {
    return;
  }
  const reply = await fetch(`/qr?text=${encodeURIComponent(S.link)}`, {
    headers: { authorization: `Bearer ${S.key}` },
  });
  if (reply.ok) {
    box.innerHTML = await reply.text();
  }
}
/** The phone step ends the setup: the page says it is done, and tries to close itself. */
function watchPhone() {
  if (stepNow() !== "phone" || S.pairedAtEntry || S.paired) {
    return;
  }
  if (S.app?.phonePaired === true) {
    S.paired = true;
    sessionStorage.removeItem("step");
    sessionStorage.removeItem("explicitStep");
    S.explicitStep = "";
    draw();
    setTimeout(() => {
      window.close();
      // A page his browser opened itself cannot close: the tab is his to close.
      if (!window.closed) {
        draw();
      }
    }, 3000);
  }
}

// MARK: - Reading again, and starting
/** The window opened: what this PC is, drawn at once, then the helper's answers, and a read every 3 seconds after. */
async function start() {
  const [computer, drawnMark] = await Promise.all([
    command(["computer"]),
    fetch("/life-l.svg").then((reply) => (reply.ok ? reply.text() : "")),
  ]);
  S.markSvg = drawnMark;
  S.computer = computer.code === 0 ? json(computer.out) : null;
  draw();
  await Promise.all([readState(), readVoiceKey()]);
  if (stepNow() === "backup") {
    await readFolders();
  }
  if (stepNow() === "phone") {
    enterPhone();
  }
  draw();
  poll();
}
/** The state again, one read after another, so a slow read never stacks up behind another. */
async function poll() {
  await readState();
  draw();
  setTimeout(poll, 3000);
}
/** The key and the step from the page's own address (`/#<key>&step=phone`), then neither in the address bar. */
function takeAddress() {
  const parts = location.hash.slice(1).split("&").filter(Boolean);
  const key = parts[0]?.includes("=") ? "" : (parts[0] ?? "");
  const step = parts.find((p) => p.startsWith("step="))?.slice(5) ?? "";
  if (key) {
    sessionStorage.removeItem("explicitStep");
    sessionStorage.setItem("key", key);
  }
  if (step) {
    sessionStorage.setItem("explicitStep", step);
    sessionStorage.setItem("step", step);
  }
  if (location.hash) {
    history.replaceState(null, "", location.pathname);
  }
}

takeAddress();
S.key = sessionStorage.getItem("key") ?? "";
S.current = sessionStorage.getItem("step") ?? "computer";
S.explicitStep = sessionStorage.getItem("explicitStep") ?? "";
S.langs[memoryLanguage()] = true;
start();
