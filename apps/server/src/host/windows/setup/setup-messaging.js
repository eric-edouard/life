// The Messaging step: one row per network, and its sign-in in place of the rows, as Life.app's Messaging page and sign-in
// window do it (`MessagingStep.swift`, `NetworkSignInView.swift`). The words are the setup catalog's. The gateway runs the
// sign-in one step at a time behind this page's own server (`setup-network-sign-in.ts`); leaving the page stops it, and it
// starts again from the rows.

import pageNow from "../page-clock.js";
import { esc, mark, whyLine } from "./setup-agents.js";
import SETUP_CATALOG from "./setup-catalog.js";
import { json, readStreamLines } from "./setup-run.js";
import { S } from "./setup-state.js";

/** @typedef {{ backfill?: string, holds?: string, icon?: string, id: string, isHomeserverMissing?: boolean, name: string, needsSignIn?: boolean, privacy?: string, state: string, why?: string }} App */
/** @typedef {{ description?: string, id: string, name: string, type?: string }} Field */
/** @typedef {{ display?: { data?: string, image?: string, type?: string }, fallbackFlow?: string, fields?: Field[], instructions?: string, loginId: string, opens?: string, stepId: string, type: string }} Step */
/** @typedef {{ code: number, error?: string }} Ran */
/** @typedef {{ error?: string, stage?: string, status?: string, step?: Step }} Line */
/** @typedef {{
 *   apps: () => App[],
 *   command: (args: string[], input: undefined, onLine: undefined, signal: AbortSignal) => Promise<Ran>,
 *   draw: () => void,
 *   hasMessaging: () => boolean,
 *   leave: () => void,
 *   refresh: () => Promise<void>,
 *   olderChats: () => string
 * }} MessagingStepDeps */

const state = /** @type {{ key: string }} */ (/** @type {unknown} */ (S));
const WORDS = SETUP_CATALOG.messaging;
const SIGN_IN = WORDS.signIn;
/** @type {Record<string, string | undefined>} */
const METHODS = WORDS.methods;
/** Concise one-line method labels for the rows list; full instructions appear when expanded before connection.
 * @type {Record<string, string>} */
const CONCISE_METHODS = {
  instagram: "Private sign-in window",
  line: "Email, password and phone PIN",
  linkedin: "Private sign-in window",
  messenger: "Private sign-in window",
  other: "Local bridge on this PC",
  telegram: "QR code or phone number",
  whatsapp: "QR code or phone number",
};
/** @type {Record<string, string | undefined>} */
const SCAN = SIGN_IN.scan;
/** Past the server's own limit for a restart (`LIMITS_MS`). */
const RESTART_LIMIT_MS = 130_000;
/** A failed restart is tried again by itself, this often and this far apart. */
const RESTART_TRIES = 3;
const RESTART_AGAIN_MS = 5000;
/** "… connected." stays this long before the rows come back. */
const CONNECTED_MS = 1000;

/** @param {string} words @param {string} [app] */
const say = (words, app = "") =>
  words.replace("{computer}", "PC").replace("{app}", app);
/** @param {string} id */
const networkOf = (id) => id.replace(/^network:/u, "");
/** What Life said of a failure, as a sentence. @param {string} why */
const reasonOf = (why) => {
  const words = why.replace(/^Not done: /u, "");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
/** @param {string} words */
const waitOf = (words) =>
  `<div class="wait" role="status"><span class="spin"></span><span>${esc(words)}</span></div>`;
/** @param {string} act @param {string} words @param {string} [more] */
const chipOf = (act, words, more = "") =>
  `<button type="button" class="chip sm" data-messaging="${act}"${more}>${esc(words)}</button>`;
/** @param {Field} field */
const isSecret = ({ type }) => type === "password" || type === "token";

/** @param {MessagingStepDeps} deps */
export function messagingStep({
  apps,
  command,
  draw,
  hasMessaging,
  leave,
  olderChats,
  refresh,
}) {
  const view = {
    /** The network being signed in, in place of the rows. @type {App | null} */
    app: null,
    /** The row expanded to preview detailed instructions before connecting. */
    expanded: "",
    isFilled: false,
    /** @type {"starting" | "form" | "waiting" | "window" | "sending" | "done" | "cancelled" | "failed"} */
    phase: "starting",
    /** The network whose bridge restarts. */
    restarting: "",
    restartWhy: "",
    since: 0,
    stage: "",
    /** @type {Step | null} */
    step: null,
    why: "",
  };
  /** What he typed: never in `view`, so never in the page's own snapshot. @type {Record<string, string>} */
  let typed = {};
  /** The other way he picked (`fallbackFlow`), kept for the keys' step. @type {string | undefined} */
  let flow;
  let running = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let closing;
  /** Each stay on the page: a restart begun on an earlier one is not tried again. */
  let stay = 0;

  /** @param {Partial<typeof view>} next */
  function show(next) {
    Object.assign(view, next);
    draw();
  }

  /** Stops the call under way: the server stops its work and closes the private window. */
  function halt() {
    running.abort();
    running = new AbortController();
    clearTimeout(closing);
    typed = {};
  }

  /** Back to the rows, read again: an unfinished sign-in left its network there, to be taken up. */
  function backToRows() {
    halt();
    show({ app: null, step: null });
    void refresh();
  }

  /** One call: its stages as they pass, then its answer.
   * @param {object} asked @param {AbortSignal} signal @returns {Promise<Line>} */
  async function ask(asked, signal) {
    const lost = { error: say(SIGN_IN.notAnswering) };
    /** @type {Line} */
    let last = lost;
    try {
      const reply = await fetch("/network/sign-in", {
        body: JSON.stringify(asked),
        headers: {
          authorization: `Bearer ${state.key}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal,
      });
      if (!reply.ok) {
        return lost;
      }
      await readStreamLines(reply.body, (/** @type {string} */ text) => {
        const line = /** @type {Line | null} */ (json(text)) ?? {
          error: SIGN_IN.unreadable,
        };
        if (signal.aborted) {
          return;
        }
        if (line.stage === "window" || line.stage === "sending") {
          show({ phase: line.stage });
        } else if (line.stage !== undefined) {
          show({ stage: line.stage });
        } else {
          last = line;
        }
      });
    } catch {
      return lost;
    }
    return last;
  }

  /** @param {string} why */
  const fail = (why) =>
    show({ phase: "failed", step: null, why: reasonOf(why) });

  /** Asks until he must act, it is done, or it failed. @param {Record<string, unknown>} first */
  async function run(first) {
    const { signal } = running;
    const network = networkOf(view.app?.id ?? "");
    /** @type {Record<string, unknown>} */
    let asked = { network, ...first };
    for (;;) {
      const { error, status, step } = await ask(asked, signal);
      if (signal.aborted) {
        return;
      }
      if (status === "done") {
        show({ phase: "done", step: null });
        closing = setTimeout(backToRows, CONNECTED_MS);
        return;
      }
      if (status === "step" && step !== undefined) {
        if (step.type === "app_keys" || step.type === "user_input") {
          typed = {};
          show({
            isFilled: (step.fields ?? []).length === 0,
            phase: "form",
            step,
          });
          return;
        }
        if (step.type !== "display_and_wait") {
          fail(SIGN_IN.needsUpdate);
          return;
        }
        show({ phase: "waiting", step });
      } else if (status !== "waiting" || view.step === null) {
        fail(error ?? SIGN_IN.unreadable);
        return;
      }
      const { loginId, stepId, type } = view.step ?? {};
      asked = { loginId, network, stepId, type };
    }
  }

  /** @param {App | null} app @param {string} [by] the login flow, when he picked the other way */
  function start(app, by) {
    halt();
    flow = by;
    show({
      app,
      expanded: "",
      phase: "starting",
      restartWhy: "",
      since: pageNow(),
      stage: "",
      step: null,
      why: "",
    });
    void run(by === undefined ? {} : { flow: by });
  }

  function submit() {
    const { isFilled, phase, step } = view;
    if (phase !== "form" || !isFilled || step === null) {
      return;
    }
    const given = typed;
    typed = {};
    show({ phase: "sending", stage: "" });
    void run({
      answers: given,
      loginId: step.loginId,
      stepId: step.stepId,
      type: step.type,
      ...(step.type === "app_keys" && flow !== undefined ? { flow } : {}),
    });
  }

  /** @param {App} app */
  async function restart(app) {
    if (view.restarting !== "") {
      return;
    }
    const here = stay;
    let why = "";
    show({ restarting: app.id, restartWhy: "" });
    for (let tries = 1; tries <= RESTART_TRIES; tries += 1) {
      const { code, error = "" } = await command(
        ["bridge", "restart"],
        undefined,
        undefined,
        AbortSignal.timeout(RESTART_LIMIT_MS)
      );
      // Life's own refusal says why; any other failure is a start that may yet come.
      const isRefused = error.startsWith("Not done: ");
      why = isRefused ? reasonOf(error) : say(WORDS.restartFailed, app.name);
      if (code === 0) {
        why = "";
      }
      if (here !== stay || code === 0 || isRefused) {
        break;
      }
      if (tries < RESTART_TRIES) {
        show({ restartWhy: say(WORDS.restartAgain, app.name) });
        await new Promise((resolve) => {
          setTimeout(resolve, RESTART_AGAIN_MS);
        });
      }
      if (here !== stay) {
        break;
      }
    }
    if (here !== stay) {
      return;
    }
    Object.assign(view, { restarting: "", restartWhy: why });
    await refresh();
    draw();
  }

  document.addEventListener("input", ({ target }) => {
    if (
      target instanceof HTMLInputElement &&
      target.dataset.signIn !== undefined
    ) {
      typed[target.dataset.signIn] = target.value;
      const isFilled = (view.step?.fields ?? []).every(
        ({ id }) => (typed[id] ?? "").trim() !== ""
      );
      show({ isFilled });
    }
  });
  document.addEventListener("keydown", ({ key, target }) => {
    if (
      key === "Enter" &&
      target instanceof HTMLInputElement &&
      target.dataset.signIn !== undefined
    ) {
      submit();
    }
  });

  /** What he typed, put back where a redraw replaced its field. @param {HTMLElement} body */
  function refill(body) {
    for (const input of body.querySelectorAll("[data-sign-in]")) {
      if (input instanceof HTMLInputElement && input.value === "") {
        input.value = typed[input.dataset.signIn ?? ""] ?? "";
      }
    }
  }

  // MARK: - Drawing

  /** @param {App} app */
  function controlOf(app) {
    const { states } = WORDS;
    const target = ` data-app="${esc(app.id)}"`;
    if (app.state === "working") {
      return `<span class="ok">${esc(states.ready)}</span>`;
    }
    if (app.state === "connecting") {
      return `<span class="quiet">${esc(states.connecting)}</span>`;
    }
    const isExpanded = view.expanded === app.id;
    if (app.state === "off") {
      return chipOf(
        "preview",
        isExpanded ? SIGN_IN.close : states.connect,
        `${target} aria-expanded="${isExpanded}"`
      );
    }
    return app.needsSignIn === true
      ? chipOf(
          "preview",
          isExpanded ? SIGN_IN.close : states.signBackIn,
          `${target} aria-expanded="${isExpanded}"`
        )
      : chipOf(
          "restart",
          view.restarting === app.id ? states.restarting : states.restart,
          `${target}${view.restarting === "" ? "" : " disabled"}`
        );
  }

  /** @param {App} app */
  function rowOf(app) {
    const network = networkOf(app.id);
    const isWorking = app.state === "working";
    const isStopped =
      (app.state === "broken" || app.state === "waiting_on_user") &&
      (app.why ?? "") !== "";
    const progress = isWorking
      ? app.holds
      : app.state === "connecting"
        ? (app.backfill ?? app.why)
        : "";
    const lines = [
      isWorking ? "" : (CONCISE_METHODS[network] ?? CONCISE_METHODS.other),
      isStopped ? "" : (progress ?? ""),
    ]
      .filter((words) => words !== "")
      .map((words) => `<span class="quiet">${esc(words)}</span>`)
      .join("");
    const why = isStopped ? `<span class="why">${esc(app.why)}</span>` : "";
    const isExpanded = view.expanded === app.id;
    const detail = isExpanded
      ? `<div class="row-detail" data-detail="${esc(network)}"><div class="say">${esc(say(METHODS[network] ?? WORDS.methods.other))}</div><div class="priv">${esc(app.privacy ?? `${app.name} chats go to Life on this PC, then to your chosen AI when read.`)}</div><div class="chips chips-start"><button type="button" class="chip sm primary" data-messaging="connect" data-app="${esc(app.id)}">${esc(SIGN_IN.next)}</button></div></div>`
      : "";
    return `<div class="irow" data-row="${esc(network)}"><img class="net-mark" src="/marks/networks/${esc(network)}.png" alt="" aria-hidden="true"><span class="tx"><b>${esc(app.name)}</b>${lines}${why}</span><span class="st">${controlOf(app)}</span></div>${detail}`;
  }

  const rowsPage = () =>
    `${mark()}<h2 class="q">${esc(WORDS.title)}</h2><p class="lead">${esc(WORDS.lead)}</p><div class="rows">${apps().map(rowOf).join("")}</div><div class="priv">Chats come to this PC. What Life reads goes to your chosen AI.</div>${whyLine(view.restartWhy)}${olderChats()}`;

  /** @param {App} app */
  function startingPart(app) {
    const { firstTime, settingUp, stages } = SIGN_IN;
    const at = stages.findIndex(({ id }) => id === view.stage);
    const label =
      stages[at]?.words ??
      (app.isHomeserverMissing === true ? say(firstTime) : "");
    const progress =
      label === ""
        ? ""
        : `<div class="say">${esc(label)}</div><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${stages.length}" aria-valuenow="${at + 1}"><i style="width:${((at + 1) / stages.length) * 100}%"></i></div>`;
    const [before = "", after = ""] = SIGN_IN.elapsed.split("{time}");
    return `<div class="tile">${waitOf(say(settingUp, app.name))}${progress}<div class="say">${esc(before)}<span data-since="${view.since}"></span>${esc(after)}</div></div><div class="chips">${chipOf("cancel", SIGN_IN.cancel)}</div>`;
  }

  /** @param {Step} step */
  function formPart({ fields = [], instructions = "", opens = "" }) {
    const site = URL.canParse(opens) ? new URL(opens) : null;
    const link =
      site?.protocol === "https:"
        ? `<div class="chips chips-start"><a class="chip" href="${esc(site.href)}" target="_blank" rel="noopener noreferrer">${esc(SIGN_IN.open.replace("{site}", site.host))}</a></div>`
        : "";
    const inputs = fields
      .map((field) => {
        const { description = "", id, name } = field;
        const about =
          description === ""
            ? ""
            : `<div class="say">${esc(description)}</div>`;
        return `<div class="field"><label for="sign-in-${esc(id)}">${esc(name)}</label><input id="sign-in-${esc(id)}" data-sign-in="${esc(id)}" type="${isSecret(field) ? "password" : "text"}" autocomplete="off" autocapitalize="off" spellcheck="false">${about}</div>`;
      })
      .join("");
    return `${instructions === "" ? "" : `<div class="say">${esc(instructions)}</div>`}${link}${inputs}`;
  }

  /** @param {App} app @param {Step} step */
  function waitingPart(app, { display = {}, fallbackFlow, instructions = "" }) {
    const { data = "", image = "", type } = display;
    const network = networkOf(app.id);
    if (
      instructions.trim() === "" &&
      (type === "nothing" || (image === "" && data === ""))
    ) {
      return waitOf(`Connecting to ${app.name}…`);
    }
    const words = (type === "qr" ? SCAN[network] : undefined) ?? instructions;
    const code = `<div class="tile"><div class="big sign-in-code">${esc(data)}</div>${type === "code" ? `<div class="chips"><button type="button" class="chip sm" data-copy-text="${esc(data)}">${esc(SIGN_IN.copyCode)}</button></div>` : ""}</div>`;
    const drawn =
      image === ""
        ? data === ""
          ? ""
          : code
        : `<div class="qrw"><img class="qr" alt="${esc(say(SIGN_IN.title, app.name))}" src="data:image/svg+xml,${encodeURIComponent(image)}"></div>`;
    const other =
      fallbackFlow === undefined
        ? ""
        : `<div class="chips">${chipOf("other", fallbackFlow === "phone" ? SIGN_IN.byPhone : SIGN_IN.anotherWay)}</div>`;
    return `${words === "" ? "" : `<div class="say">${esc(words)}</div>`}${drawn}${waitOf(say(SIGN_IN.waiting, app.name))}${other}`;
  }

  /** @param {App} app */
  function signInPart(app) {
    const { phase, step } = view;
    if (phase === "starting") {
      return startingPart(app);
    }
    if (phase === "form" && step !== null) {
      return formPart(step);
    }
    if (phase === "waiting" && step !== null) {
      return waitingPart(app, step);
    }
    if (phase === "window") {
      return `<div class="tile"><b>${esc(SIGN_IN.window.title)}</b><div class="say">${esc(say(SIGN_IN.window.lead, app.name))}</div></div>${waitOf(say(SIGN_IN.waiting, app.name))}`;
    }
    if (phase === "sending") {
      return waitOf(SIGN_IN.sending);
    }
    if (phase === "done") {
      return `<div class="say" role="status"><b class="ok">✓</b> ${esc(say(SIGN_IN.connected, app.name))}</div>`;
    }
    return phase === "cancelled"
      ? `<div class="say" role="status">${esc(SIGN_IN.cancelled)}</div>`
      : `<div role="alert">${whyLine(view.why)}</div>`;
  }

  const page = () =>
    view.app === null
      ? rowsPage()
      : `${mark()}<h2 class="q">${esc(say(SIGN_IN.title, view.app.name))}</h2>${signInPart(view.app)}`;

  /** The cream answer, and the quiet one beside it: every state of a sign-in has a way back to the rows. */
  function answers() {
    const { app, isFilled, phase } = view;
    if (app === null) {
      return {
        go: hasMessaging() ? "Continue" : "Skip for now",
        isOff: false,
        skip: null,
      };
    }
    if (phase === "cancelled" || phase === "failed") {
      return { go: SIGN_IN.tryAgain, isOff: false, skip: SIGN_IN.close };
    }
    return {
      go: phase === "form" ? SIGN_IN.next : null,
      isOff: !isFilled,
      skip: phase === "done" ? null : SIGN_IN.finishLater,
    };
  }

  /** A tap on one of the page's own buttons, or on the foot's. True when it was the step's to take.
   * @param {HTMLButtonElement} button */
  function tap(button) {
    const { app: id, messaging } = button.dataset;
    const { app, phase, step } = view;
    const row = apps().find((x) => x.id === id);
    if (messaging === "preview" && row !== undefined) {
      show({ expanded: view.expanded === row.id ? "" : row.id });
    } else if (messaging === "connect" && row !== undefined) {
      start(row);
    } else if (messaging === "restart" && row !== undefined) {
      void restart(row);
    } else if (messaging === "cancel") {
      halt();
      show({ phase: "cancelled", step: null });
    } else if (messaging === "other") {
      start(app, step?.fallbackFlow);
    } else if (app === null) {
      if (button.id !== "go") {
        return false;
      }
      leave();
    } else if (button.id === "go") {
      if (phase === "form") {
        submit();
      } else {
        start(app);
      }
    } else if (button.id === "skip" || button.id === "back") {
      backToRows();
    } else {
      return false;
    }
    return true;
  }

  /** The step left, or entered again: its sign-in stops and the rows show. */
  function stop() {
    halt();
    stay += 1;
    Object.assign(view, {
      app: null,
      expanded: "",
      restarting: "",
      restartWhy: "",
      step: null,
    });
  }

  return { answers, page, refill, stop, tap, view };
}

export default null;
