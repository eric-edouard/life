// Setup's page on Windows: the Mac's setup window (apps/mac/Sources/LifeApp/SetupWindow.swift), step by step, as the
// approved design draws it (docs/design/2026-11-28-onboarding). It reads the state again every 3 seconds and runs setup's
// helper commands through the supervisor (`POST /run`, allowlisted there): a step whose answer is known is skipped, and every
// answer is one command, one settings write or one page in his browser.

import {
  cleanPhone,
  createStepsUI,
  E164,
  invalidPhone,
} from "./setup-steps.js";

const STEPS = [
  "computer",
  "you",
  "ai",
  "langs",
  "sources",
  "far",
  "backup",
  "phone",
];
/** The languages setup offers, in the design's order. */
const LANGS = [
  "English",
  "French",
  "German",
  "Spanish",
  "Thai",
  "Italian",
  "Portuguese",
];
/** What each PC language is called in English: Life writes his memory in it. */
const LANGUAGE_NAMES = {
  de: "German",
  en: "English",
  es: "Spanish",
  fr: "French",
  it: "Italian",
  pt: "Portuguese",
  th: "Thai",
};
/** The three answers of "How far back", by the range's place (the helper offers exactly these three). */
const FAR = ["Read 3 months", "Read the last year", "Read everything"];
/** Where he makes his ElevenLabs key, and where OpenRouter's credits are bought. */
const ELEVEN_KEYS = "https://elevenlabs.io/app/settings/api-keys";
const OPENROUTER_CREDITS = "https://openrouter.ai/settings/credits";

/** The page's state: what the steps draw and what the answers wrote. A page's own data, so no shape is declared.
 * @type {any} */
const S = {
  ai: null,
  app: null,
  backupKey: null,
  code: "",
  codeTimer: 0,
  computer: null,
  current: "computer",
  drawn: "",
  elevenKey: "",
  elevenWhy: "",
  email: "",
  extraGoogle: "",
  far: null,
  flows: {},
  folder: null,
  folders: [],
  hasBackup: false,
  ints: [],
  key: "",
  langs: {},
  link: "",
  markSvg: "",
  name: "",
  needsAI: false,
  openedUrl: "",
  origin: "",
  originWhy: "",
  paired: false,
  pairedAtEntry: false,
  phone: "",
  picked: {},
  rowWhy: {},
  saveWhy: "",
  settings: {},
  voiceKeySet: false,
};

// MARK: - The supervisor

/** One helper command's lines as they come, and its exit: `exit: <code>` is the server's last line, an `error:` line
 * carries what the command said of its failure. */
async function command(args, input, onLine) {
  const reply = await fetch("/run", {
    body: JSON.stringify({ args, input }),
    headers: {
      authorization: `Bearer ${S.key}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  if (!reply.ok) {
    return { code: -1, error: "Life refused that.", lines: [], out: "" };
  }
  const lines = [];
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const keep = (line) => {
    lines.push(line);
    // A page the command opened in his browser (`open: <url>`): the supervisor opened it there, and the step says so.
    if (line.startsWith("open: ")) {
      S.openedUrl = line.slice(6).trim();
      draw();
    }
    if (onLine) {
      onLine(line);
    }
  };
  for (;;) {
    const read = await reader.read();
    if (read.done) {
      break;
    }
    buffer += decoder.decode(read.value, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const line of parts) {
      keep(line);
    }
  }
  if (buffer) {
    keep(buffer);
  }
  let code = -1;
  let error = "";
  const out = [];
  for (const line of lines) {
    if (line.startsWith("exit: ")) {
      code = Number(line.slice(6));
    } else if (line.startsWith("error: ")) {
      error = line.slice(7);
    } else {
      out.push(line);
    }
  }
  return { code, error, lines: out, out: out.join("\n") };
}

/** A command's JSON answer, or null. */
function json(out) {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

/** One JSON answer of the page's own server (`/integrations`, `/app`, `/settings`), or null. */
async function readJson(path) {
  const reply = await fetch(path, {
    headers: { authorization: `Bearer ${S.key}` },
  });
  return reply.ok ? await reply.json() : null;
}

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

/** The integration `id` as the supervisor reads it now. */
const integrationOf = (id) => S.ints.find((x) => x.id === id);

/** The AI's integration: what "How far back" prices, and where DeepSeek's first word shows. */
const aiIntegration = () => integrationOf("ai");

const started = () => S.app?.started === true;

/** Where his words go, and what each costs: the Mac's own three answers (`AIPick`). */
const AI_PICKS = [
  {
    fig: "in your plan",
    id: "claude",
    line: "Your words go to Anthropic. Uses your Claude Pro or Max plan; usually the best answers.",
    name: "Claude",
  },
  {
    fig: "$5–20",
    figSmall: "a month, by use",
    id: "openrouter",
    line: "Your words go to OpenRouter, then to DeepSeek V4.1 Flash, only at providers that keep nothing.",
    name: "DeepSeek",
  },
  {
    fig: "",
    id: "both",
    line: "Your memory on DeepSeek, Life's agents on Claude. Your words go to both.",
    name: "Both",
  },
];

/** The PC's own language, named in English: what `init --language` writes his memory in. */
function memoryLanguage() {
  const code = (navigator.language || "en").slice(0, 2);
  return LANGUAGE_NAMES[code] ?? "English";
}

// MARK: - The state a step is skipped on

/** Which answers make a step unnecessary: the AI's only once it works, so a broken one keeps its step. */
function isKnown(id) {
  switch (id) {
    case "ai":
      return started() && S.ai === null && aiIntegration()?.state === "working";
    case "backup":
      return S.hasBackup && S.backupKey === null;
    case "far":
      return aiIntegration()?.howFarBack?.picked !== undefined;
    case "you":
      return started();
    default:
      return false;
  }
}

const live = () => STEPS.filter((id) => !isKnown(id));

/** The step shown: the one he reached, or, once its answer is known, the next one still unanswered. */
function stepNow() {
  const all = live();
  const at = all.indexOf(S.current);
  return at >= 0 ? S.current : (all[0] ?? "phone");
}

/** The step's place among the ones he still has to answer. */
const stepAt = () => live().indexOf(stepNow());

function go(by) {
  const all = live();
  const at = Math.max(0, Math.min(all.length - 1, stepAt() + by));
  S.current = all[at] ?? "phone";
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

/** The sources setup offers: Google first, no Gmail duplicate, no Apple Health (enabled on phone sync), and no macOS ones (`appHere`). */
function sources() {
  const all = S.ints.filter(
    (x) =>
      x.group === "sources" &&
      x.id !== "source:gmail" &&
      x.id !== "source:apple-health"
  );
  return [
    ...all.filter((x) => x.id === "google"),
    ...all.filter((x) => x.id !== "google"),
  ];
}

const hasEnabledSources = () => sources().some((x) => x.state !== "off");

/** The cloud a copy would go to, by the folder's first name: what may never read his key. */
const provider = () => S.folder?.name?.split(" ")[0] ?? "Life";

const STEPS_UI = createStepsUI({
  AI_PICKS,
  aiIntegration,
  hasEnabledSources,
  integrationOf,
  LANGS,
  phoneOriginProblem,
  picked,
  provider,
  S,
  sources,
});

/** What connecting would do, none while a ticked row connects, and what is left once nothing more can be done here. */
function sourcesAnswer() {
  const on = sources().filter((x) => S.picked[x.id] && x.state === "off");
  const ticked = sources().filter((x) => S.picked[x.id] || x.state !== "off");
  if (ticked.length === 0) {
    return "Skip for now";
  }
  if (
    ticked.some(
      (x) => x.state === "connecting" || x.state === "waiting_on_user"
    )
  ) {
    return null;
  }
  if (on.length > 0) {
    return `Connect ${on.length}`;
  }
  const broken = ticked.filter((x) => x.state === "broken").length;
  return broken > 0 ? `Continue, fix ${broken} later` : "Continue";
}

/** The range "How far back" would read from: Life's pick from the server until he picks another. */
function picked() {
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  if (choices.length === 0) {
    return null;
  }
  return (
    choices.find((c) => c.from === S.far) ??
    choices.find((c) => c.pick) ??
    choices[0]
  );
}

/** The one cream answer at the foot, or none while the step has nothing to answer. */
function answer() {
  const id = stepNow();
  switch (id) {
    case "ai":
      return S.flows.ai?.done === true ? "Continue" : null;
    case "backup":
      if (S.backupKey) {
        return "I saved it";
      }
      return S.folders.length === 0 ? "Skip for now" : "Back up here";
    case "computer":
      return "Start";
    case "far": {
      if (!hasEnabledSources()) {
        return "Continue";
      }
      const choices = aiIntegration()?.howFarBack?.choices ?? [];
      const at = choices.findIndex((c) => c.from === picked()?.from);
      return at >= 0 ? FAR[at] : null;
    }
    case "langs":
      return S.voiceKeySet ? "Continue" : null;
    case "sources":
      return sourcesAnswer();
    case "you":
      return S.name.trim() && !invalidPhone(S.phone) ? "That’s me" : null;
    default:
      return null;
  }
}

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
  const x = integrationOf(id);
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
  let googleAccount = "";
  for (const x of on) {
    if (x.id === "google") {
      if (!S.email) {
        S.rowWhy.google = "Life needs your email address to sign in to Google.";
        continue;
      }
      const signedIn = await command(["connect-google", S.email]);
      if (signedIn.code !== 0) {
        S.rowWhy.google = signedIn.error;
        continue;
      }
      S.rowWhy.google = undefined;
      googleAccount = S.email;
      added.push("gmail");
    } else if (x.id.startsWith("source:")) {
      added.push(x.id.slice("source:".length));
    }
  }
  if (added.length > 0) {
    const patch = {
      sources: [
        ...(S.settings.sources ?? []),
        ...added.filter((a) => !(S.settings.sources ?? []).includes(a)),
      ],
    };
    if (googleAccount && !S.settings.appointmentsCalendar) {
      patch.appointmentsCalendar = {
        account: googleAccount,
        calendar: "primary",
      };
    }
    await writeSettings(patch);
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

/** One settings write, checked whole by the helper; what it said when it refused is kept for the step that asked. */
async function writeSettings(change) {
  const wrote = await command(["settings", "set", JSON.stringify(change)]);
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
  if (!(await writeSettings({ backfillFrom: from }))) {
    draw();
    return;
  }
  go(1);
}

/** The languages answered: voice starts here with ElevenLabs (`voice start`, the scribe mode), and voice becomes a source. */
async function startVoice() {
  await command(["voice", "start"]);
  await command(["voice", "language-mode", "scribe"]);
  const listed = S.settings.sources ?? [];
  if (!listed.includes("voice")) {
    await writeSettings({ sources: [...listed, "voice"] });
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
  const flow = S.flows[id];
  if (!flow || flow.running) {
    return;
  }
  flow.running = true;
  flow.why = "";
  draw();
  if (id === "ai" && S.needsAI) {
    const args = aiCommand();
    const begun = args ? await command(args) : { code: -1, error: "" };
    if (begun.code !== 0) {
      flow.why = begun.error || "Life couldn't start on this PC.";
      flow.running = false;
      draw();
      return;
    }
    S.needsAI = false;
    await readState();
  }
  while (flow.at < flow.lines.length) {
    const line = flow.lines[flow.at];
    S.openedUrl = "";
    const ok = await line.run();
    if (!ok) {
      flow.why = line.why;
      flow.running = false;
      draw();
      return;
    }
    flow.at += 1;
    draw();
  }
  flow.running = false;
  draw();
}

/** The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name and email. */
function aiCommand() {
  if (!S.ai) {
    return null;
  }
  if (started()) {
    return ["ai", S.ai];
  }
  const cleaned = cleanPhone(S.phone);
  return [
    "init",
    "--name",
    S.name,
    "--engine",
    S.ai,
    "--language",
    memoryLanguage(),
    ...(S.email ? ["--email", S.email] : []),
    ...(cleaned && E164.test(cleaned) ? ["--phone", cleaned] : []),
  ];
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

/** Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done. */
const creditsDone = () =>
  aiIntegration()?.requirements.some((r) => r.kind === "credits" && r.done) ===
  true;

/** Step 3's lines, in the design's order: Claude found or installed and signed in, then OpenRouter's key, its credits and
 * a first word with DeepSeek. A failed line stops the flow until its fix runs it again. */
function aiLines(choice) {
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
  S.flows.ai = { at: 0, lines: aiLines(choice), running: false, why: "" };
  runFlow("ai");
}

/** "Set up ElevenLabs": their API keys page in his browser, then the field where he pastes his key. */
function startVoiceFlow() {
  S.flows.voice = {
    at: 0,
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

/** Why Windows cannot show a phone pairing QR yet, as computed by the setup server (`phonePairProblemOf`). */
function phoneOriginProblem() {
  return S.app?.phonePairProblem ?? "";
}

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
    JSON.stringify({ connector: { origin: parsed.origin } }),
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
    sessionStorage.setItem("key", key);
  }
  if (step) {
    sessionStorage.setItem("step", step);
  }
  if (location.hash) {
    history.replaceState(null, "", location.pathname);
  }
}

takeAddress();
S.key = sessionStorage.getItem("key") ?? "";
S.current = sessionStorage.getItem("step") ?? "computer";
S.langs[LANGUAGE_NAMES[(navigator.language || "en").slice(0, 2)] ?? "English"] =
  true;
start();
