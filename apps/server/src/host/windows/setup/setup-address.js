// The web address page: the Mac's own (`AddressStep.swift`, `WebAddressPicker.swift`), with the same words. The name
// Life keeps for this PC is the default; "Pick my own" makes it a field, each name he stops on checked by the relay, then
// the answer takes it, each stage ticking as it passes.

import pageNow from "../page-clock.js";
import { esc, whyLine } from "./setup-agents.js";

/** @typedef {{ address?: string | null, canChange?: boolean, customPick?: string | null, expires?: string | null, name?: string | null, pendingName?: string | null, refused?: string | null, renewFailed?: string | null }} WebStatus
 * @typedef {{ reason?: string, status: string, suggestions?: string[] }} WebCheck
 * @typedef {{
 *   web: WebStatus | null,
 *   webCheck: WebCheck | null,
 *   webName: string,
 *   webOwn: boolean,
 *   webPassed: string[],
 *   webPhase: "later" | "making" | "picking" | "waiting",
 *   webRefused: string,
 *   webState: string
 * }} WebState
 * @typedef {{ done?: string, error?: string, refused?: string, stage?: string, waiting?: string }} PickLine */

const SUFFIX = ".hostedbyme.app";
/** How long a name must stand before it is checked (the relay takes 60 checks a minute from one computer). */
const CHECK_AFTER_MS = 450;
const CHECK_LIMIT_MS = 15_000;
/** A pick waits on its certificate: well under a minute, with room. */
const PICK_LIMIT_MS = 180_000;

const labelOf = (/** @type {string | null | undefined} */ address) =>
  (address ?? "").replace("https://", "").replace(SUFFIX, "");
const isSet = (/** @type {string | null | undefined} */ value) =>
  (value ?? "") !== "";
const hasAddress = (/** @type {WebState} */ S) => isSet(S.web?.address);
/** Whether a web address is absent, still provisioning, live, or has an expired certificate.
 * @param {WebStatus | null | undefined} web
 * @param {number} [now]
 * @returns {"absent" | "expired" | "pending" | "ready" | "unknown"} */
export function webAddressStateOf(web, now = pageNow()) {
  if (!isSet(web?.address)) {
    return isSet(web?.pendingName) ? "pending" : "absent";
  }
  if (!isSet(web?.expires)) return "pending";
  const until = Date.parse(web?.expires ?? "");
  if (!Number.isFinite(until)) return "unknown";
  return until > now ? "ready" : "expired";
}
/** The address once it has a live certificate, so it answers from outside. */
const readyAddress = (/** @type {WebState} */ S) =>
  webAddressStateOf(S.web) === "ready" ? (S.web?.address ?? null) : null;
const isPending = (/** @type {WebState} */ S) => isSet(S.web?.pendingName);
/** The name kept for this PC: its random one, or his pick that waits on the phone. */
const shownName = (/** @type {WebState} */ S) =>
  labelOf(S.web?.address ?? S.web?.name);
/** He can still pick: no address yet, or a random one he may rename once. */
const isPicking = (/** @type {WebState} */ S) =>
  S.web !== null &&
  S.webPhase === "picking" &&
  !isPending(S) &&
  (!hasAddress(S) ||
    (S.web.canChange === true &&
      (S.webOwn || webAddressStateOf(S.web) === "ready")));

/** The address is on its way, or its first read failed (Life restarts for a few seconds after a source is added): its
 * status is worth reading again. */
export const isWebAddressSettling = (/** @type {WebState} */ S) =>
  S.web === null
    ? S.webState === "failed"
    : S.webPhase !== "making" &&
      !isPicking(S) &&
      (isPending(S) || !isSet(readyAddress(S)));

/** A name as he types it: lowercase, a space becomes a hyphen, what a name can't hold is dropped.
 * @param {string} raw */
const typedName = (raw) =>
  raw
    .toLowerCase()
    .replaceAll(/\s+/g, "-")
    .replaceAll(/[^a-z0-9-]/g, "")
    .slice(0, 30);

/** The names the relay would answer: a malformed one never leaves this PC (`AddressLabel`, `apps/web-relay/wire.ts`).
 * @param {string} name */
const isWellFormed = (name) =>
  /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(name) && !name.includes("--");

export const addressAnswerOf = (/** @type {WebState} */ S) => {
  if (!isPicking(S)) {
    return webAddressStateOf(S.web) === "expired" ? "Close" : "Done";
  }
  if (!S.webOwn) {
    return hasAddress(S) ? "Done" : "Continue";
  }
  return S.webCheck?.status === "free" ? "Use this name" : "Continue";
};

export const isAddressAnswerOff = (/** @type {WebState} */ S) =>
  S.webPhase === "making" ||
  (isPicking(S) &&
    S.webOwn &&
    S.webName !== "" &&
    S.webCheck?.status !== "free");

/** @type {Record<string, string | undefined>} */
const BLOCKED = {
  company: "it names another company",
  "sign-in": "it could pass for a sign-in or bank page",
};

/** @param {string} action
 * @param {string} label
 * @param {string} [look] */
const chip = (action, label, look = "") =>
  `<button type="button" class="chip${look}" data-web="${action}">${esc(label)}</button>`;
/** @param {string} words */
const say = (words) => `<span class="say">${esc(words)}</span>`;
/** @param {string} words */
const bad = (words) => `<span class="why">${esc(words)}</span>`;
/** @param {string} words */
const good = (words) =>
  `<span class="say"><span class="ok">✓</span> ${esc(words)}</span>`;
const spin = '<span class="spin"></span>';
/** @param {string} address */
const copyChip = (address) =>
  `<button type="button" class="chip" data-copy-text="${esc(address)}">Copy</button>`;

const keepChip = (/** @type {WebState} */ S) =>
  chip(
    "keep",
    hasAddress(S)
      ? "Keep current address"
      : isSet(S.web?.customPick)
        ? `Keep ${shownName(S)}`
        : "Use random name",
    " quiet"
  );

/** What the relay said of the name he typed. */
const checkHtml = (/** @type {WebState} */ S) => {
  const name = S.webName;
  const check = S.webCheck;
  switch (check?.status) {
    case undefined: {
      return say("3 to 30 letters, numbers or hyphens.") + keepChip(S);
    }
    case "checking": {
      return spin + say("Checking…");
    }
    case "free": {
      return good(`${name} is free.`);
    }
    case "taken": {
      const names = (check.suggestions ?? [])
        .slice(0, 3)
        .map(
          (s) =>
            `<button type="button" class="chip sm" data-web="try" data-name="${esc(s)}">${esc(s)}</button>`
        );
      return `${bad(`Someone has ${name}.`)}${keepChip(S)}${names.length > 0 ? `<div class="chips chips-start web-names">${names.join("")}</div>` : ""}`;
    }
    case "retired": {
      return bad(`${name} was used before, so it stays retired.`);
    }
    case "blocked": {
      return bad(
        `Not allowed: ${BLOCKED[check.reason ?? ""] ?? "Life keeps this name"}.`
      );
    }
    case "malformed": {
      return bad(
        "Use 3 to 30 letters, numbers or hyphens. Can’t start or end with a hyphen."
      );
    }
    default: {
      return (
        say("Couldn’t reach hostedbyme.app to check.") +
        chip("retry", "Try again") +
        (shownName(S) === ""
          ? ""
          : chip("keep", `Keep ${shownName(S)}`, " quiet"))
      );
    }
  }
};

/** Where the name stands, under its line: filled in place (`fillWebStatus`), so an answer never takes his cursor. */
const statusHtml = (/** @type {WebState} */ S) => {
  if (S.webRefused !== "") {
    return (
      bad(`Couldn’t claim that name: ${S.webRefused}. Pick another.`) +
      (S.webOwn ? "" : chip("own", "Pick my own"))
    );
  }
  if (S.webOwn) {
    return checkHtml(S);
  }
  const { address } = S.web ?? {};
  return (
    good(
      hasAddress(S)
        ? "Current address. Nothing to do."
        : "Ready. Nothing to do."
    ) +
    (isSet(address) ? copyChip(address ?? "") : "") +
    chip("own", "Pick my own") +
    (!hasAddress(S) && isSet(S.web?.customPick)
      ? chip("random", "Use random name", " quiet")
      : "")
  );
};

/** @param {HTMLElement} body
 * @param {WebState} S */
export const fillWebStatus = (body, S) => {
  const row = body.querySelector("#web-status");
  if (row !== null) {
    const html = statusHtml(S);
    if (/** @type {HTMLElement} */ (row).dataset.html !== html) {
      /** @type {HTMLElement} */ (row).dataset.html = html;
      row.innerHTML = html;
    }
  }
};

/** @param {string} name the name's own markup, between the scheme and the domain */
const addressLine = (name) =>
  `<div class="web-line"><span>https://</span>${name}<span>${SUFFIX}</span></div>`;
/** @param {string} name */
const nameHtml = (name) => `<b>${esc(name === "" ? "··········" : name)}</b>`;

/** @type {[id: string, words: string, wait: string][]} */
const STAGES = [
  ["name", "Name kept for this PC", ""],
  ["certificate", "Certificate", "under a minute"],
  ["reachable", "Reachable from Claude and ChatGPT", ""],
];

const stagesHtml = (/** @type {WebState} */ S) => {
  const at = STAGES.findIndex(([id]) => !S.webPassed.includes(id));
  const rows = STAGES.map(([id, words, wait], i) =>
    S.webPassed.includes(id)
      ? `<li class="done"><span>${words}</span></li>`
      : i === at
        ? `<li class="now"><span>${words}</span><small>${spin}${wait}</small></li>`
        : `<li><span>${words}</span></li>`
  );
  return `<ol class="steps">${rows.join("")}</ol>`;
};

/** @param {string} question
 * @param {string} lead */
const top = (question, lead) =>
  `<h2 class="q">${question}</h2><p class="lead">${esc(lead)}</p>`;

const pickingHtml = (/** @type {WebState} */ S) => {
  const lead = webAddressStateOf(S.web) === "expired"
    ? "This address has stopped. You can rename it once."
    : hasAddress(S)
    ? "Claude and ChatGPT reach this PC here. You can keep this random address or rename it once."
    : "Claude and ChatGPT reach the Life on this PC here. It already has one; keep it, or pick a name you’ll recognise.";
  const line = S.webOwn
    ? '<input id="web-name" aria-label="Your name for this address" placeholder="your-name" autocomplete="off" autocapitalize="off" spellcheck="false">'
    : nameHtml(shownName(S));
  return `${top("Your Life’s web address", lead)}<div class="tile">${addressLine(line)}<div class="web-status" id="web-status" role="status"></div></div><div class="priv eye">Anyone can see this address: it’s listed in public certificate logs. Pick something that isn’t your full name.</div><div class="priv link">You pick it once. Changing it later means connecting Claude and ChatGPT again.</div><div class="priv">Checking a name sends it to Life’s relay.</div>`;
};

/** @param {string} address
 * @param {WebState} S */
const onlineHtml = (address, S) =>
  `${top("Your Life is online", "Add it to Claude or ChatGPT whenever you like; your phone shows how.")}<div class="tile">${addressLine(nameHtml(labelOf(address)))}<div class="web-status">${good("Secure and reachable.")}${copyChip(address)}</div>${whyLine(S.web?.renewFailed)}</div>`;

/** Keep Check again in place while the last known address is stopped.
 * @param {string | undefined} state */
export const expiredAddressHtml = (state) => {
  const checking = state === "checking";
  const words = checking
    ? "Checking…"
    : state === "failed"
      ? "Couldn’t check again"
      : "Certificate expired";
  return `<span class="flag" role="status">${words}</span><button type="button" class="chip sm" data-retry-web${checking ? " disabled" : ""}>Check again</button>`;
};

const afterHtml = (/** @type {WebState} */ S) => {
  if (S.webPhase === "making") {
    return `${top("Making it yours", "Under a minute. This page can stay open.")}<div class="tile">${addressLine(nameHtml(S.webName === "" ? shownName(S) : S.webName))}</div>${stagesHtml(S)}`;
  }
  const status = webAddressStateOf(S.web);
  if (isPending(S)) {
    const address = S.web?.address ?? "";
    const hasActive = status === "ready";
    // The address that works now stays at hand: only it can be copied.
    return `${top("Finishing your new address", `Setting up ${S.web?.pendingName}${SUFFIX} in the background.${hasActive ? " Your existing address stays active." : ""}`)}${hasActive ? `<div class="tile">${addressLine(nameHtml(labelOf(address)))}<div class="web-status">${good("Current address.")}${copyChip(address)}</div></div>` : ""}`;
  }
  if (status === "expired") {
    const address = S.web?.address ?? "";
    return `${top("Web address stopped", "This address’s certificate expired. Life renews it automatically while this PC is online.")}<div class="tile">${addressLine(nameHtml(labelOf(address)))}<div class="web-status">${expiredAddressHtml(S.webState)}${S.web?.canChange === true ? chip("own", "Pick my own") : ""}</div></div>`;
  }
  const ready = readyAddress(S);
  if (S.webPhase === "later" && ready !== null && S.web?.canChange === true) {
    return `${top("Couldn’t finish the rename yet", "Your existing address still works. You can try again now or come back later.")}<div class="chips chips-start">${chip("again", "Try again")}</div>`;
  }
  if (ready !== null) {
    return onlineHtml(ready, S);
  }
  return S.webPhase === "waiting"
    ? top(
        "Waiting on your iPhone",
        "Life gets the address once your iPhone finishes confirming this PC. Nothing to do; you can close this page."
      )
    : top(
        "It finishes by itself",
        "Your address isn’t ready yet, and it’ll show up in Life on its own. Nothing to do; you can close this page."
      );
};

/** The page's body under its mark. */
export const addressHtml = (/** @type {WebState} */ S) => {
  if (S.web === null || webAddressStateOf(S.web) === "unknown") {
    const isFailed = S.web !== null || S.webState === "failed";
    return `${top("Your Life’s web address", "You can close this page and choose an address later from setup.")}<div class="tile"><div class="web-status" role="status">${isFailed ? `${bad("Life couldn’t read the address.")}<button type="button" class="chip" data-retry-web>Try again</button>` : spin + say("Checking…")}</div></div>`;
  }
  return isPicking(S) ? pickingHtml(S) : afterHtml(S);
};

/** @typedef {{ aborted?: boolean, code: number, out: string }} Ran */
/** @param {{
 *   command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<Ran>,
 *   draw: () => void,
 *   json: (text: string) => unknown,
 *   leave: () => void,
 *   S: WebState
 * }} ctx */
export function createAddressActions({ command, draw, json, leave, S }) {
  let timer = 0;
  let checking = new AbortController();
  let generation = 0;
  let reading = false;

  const stop = () => {
    clearTimeout(timer);
    checking.abort();
  };

  // A recheck can overtake a poll. Only the newest read can replace what he sees.
  async function readWebStatus(background = false) {
    if (background && reading) return;
    const current = ++generation;
    reading = true;
    if (!background) S.webState = "checking";
    const result = await command(["web-address", "status"]).catch(() => null);
    if (current !== generation) return;
    reading = false;
    const read = result?.code === 0 ? json(result.out) : null;
    const status =
      typeof read === "object" && read !== null
        ? /** @type {WebStatus} */ (read)
        : null;
    S.webState = status === null ? "failed" : "loaded";
    // What was read stays when a later read fails: only the first one has nothing to show.
    S.web = status ?? S.web;
    if (isPicking(S) && !S.webOwn) {
      S.webRefused = S.web?.refused ?? "";
    }
  }

  /** The page opened: nothing typed, nothing asked, his address read. */
  function enterAddress() {
    stop();
    Object.assign(S, {
      web: null,
      webCheck: null,
      webName: "",
      webOwn: false,
      webPassed: [],
      webPhase: "picking",
      webRefused: "",
    });
    void readWebStatus().then(draw);
  }

  /** A keystroke: the name checked once he stops; an answer for a name he changed since is dropped.
   * @param {string} raw */
  function typeWebName(raw) {
    stop();
    const name = typedName(raw);
    S.webName = name;
    S.webRefused = "";
    S.webCheck = name === "" ? null : { status: "checking" };
    if (name !== "") {
      timer = Number(
        setTimeout(() => {
          void check(name);
        }, CHECK_AFTER_MS)
      );
    }
    draw();
  }

  /** @param {string} name */
  async function check(name) {
    if (!isWellFormed(name)) {
      S.webCheck = { status: "malformed" };
      draw();
      return;
    }
    checking = new AbortController();
    const { signal } = checking;
    const result = await command(
      ["web-address", "check", name],
      undefined,
      undefined,
      AbortSignal.any([signal, AbortSignal.timeout(CHECK_LIMIT_MS)])
    );
    if (signal.aborted) {
      return;
    }
    const said = /** @type {WebCheck | null} */ (json(result.out.trim()));
    S.webCheck =
      result.code === 0 && typeof said?.status === "string"
        ? said
        : { status: "unreachable" };
    draw();
  }

  /** @param {string[]} args */
  async function pick(args) {
    stop();
    generation += 1;
    reading = false;
    S.webPassed = [];
    S.webPhase = "making";
    draw();
    /** @type {PickLine} */
    let last = {};
    await command(
      ["web-address", ...args],
      undefined,
      (line) => {
        const said = /** @type {PickLine | null} */ (json(line));
        if (typeof said?.stage === "string") {
          S.webPassed = [...S.webPassed, said.stage];
          draw();
        } else if (typeof said === "object" && said !== null) {
          last = said;
        }
      },
      AbortSignal.timeout(PICK_LIMIT_MS)
    );
    // Life may have made it anyway: its status says.
    await readWebStatus();
    S.webCheck = null;
    if (isSet(last.refused) && !isPending(S)) {
      S.webRefused = last.refused ?? "";
      S.webPhase = "picking";
    } else {
      S.webPhase = last.waiting !== undefined ? "waiting" : "later";
    }
    draw();
  }

  /** The page's one answer. */
  async function answerAddress() {
    const own = S.webOwn && S.webName !== "" ? S.webName : "";
    if (!isPicking(S) || (hasAddress(S) && own === "")) {
      leave();
      return;
    }
    if (hasAddress(S)) {
      await pick(["change", own]);
      return;
    }
    // No name keeps the random one; his earlier pick is asked for by its name, or it would be replaced.
    const name = own === "" ? (S.web?.customPick ?? "") : own;
    await pick(name === "" ? ["pick"] : ["pick", name]);
  }

  /** @param {string} action
   * @param {string} [name] */
  function webTap(action, name = "") {
    if (action === "own") {
      S.webPhase = "picking";
      S.webOwn = true;
      typeWebName("");
      /** @type {HTMLInputElement | null} */
      const field = document.querySelector("#web-name");
      field?.focus();
    } else if (action === "keep") {
      stop();
      S.webOwn = false;
      S.webRefused = "";
      S.webName = "";
      S.webCheck = null;
      draw();
    } else if (action === "try") {
      typeWebName(name);
    } else if (action === "retry") {
      typeWebName(S.webName);
    } else if (action === "again") {
      S.webPhase = "picking";
      typeWebName(S.webName);
    } else if (action === "random") {
      S.webName = "";
      void pick(["pick"]);
    }
  }

  return { answerAddress, enterAddress, readWebStatus, typeWebName, webTap };
}

export default null;
