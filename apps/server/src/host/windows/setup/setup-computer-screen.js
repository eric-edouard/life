// "Let your computer reach you": one use of his screen at a time, each with its own picture and its own yes (his pick of
// 25 Dec 2026). Its twin is the Mac's (SetupComputerScreen.swift): what is on stands in the settings and in Windows' own
// answers alone, so a reload goes on at the first use he has not answered.

import { esc, whyLine } from "./setup-agents.js";
import { isAlone, S as setupState, started } from "./setup-state.js";

/** @typedef {"screen_recording" | "microphone" | "accessibility"} Check */
/** @typedef {"find" | "calls" | "phone"} UseId */
/** Where adding Windows' text reading stands: not asked, being added, opened in Windows' Settings, or failed.
 * @typedef {"" | "adding" | "settings" | "failed"} Adding */
/** @typedef {{
 *   saveWhy: string,
 *   screenAccess: Record<Check, "done" | "missing" | "refused"> | null,
 *   screenAdding: Adding,
 *   screenAsked: Check[],
 *   screenAt: number,
 *   screenSaveFailed: boolean,
 *   screenUnread: string,
 *   screenUses: UseId[],
 *   settings: {
 *     host?: { screenOnPhone?: boolean },
 *     screen?: { remembersWords?: boolean },
 *     voice?: { listensToCalls?: boolean },
 *   },
 * }} ScreenState */

const S = /** @type {ScreenState} */ (/** @type {unknown} */ (setupState));

const LIGHTS = '<div class="lights"><i></i><i></i><i></i></div>';
/** The page's photo, drawn: a cabin by a lake. */
const CABIN =
  '<svg aria-hidden="true" class="pic" preserveAspectRatio="xMidYMid slice" viewBox="0 0 212 118"><path class="sky" d="M0 0h212v118H0z"/><path class="hills" d="m0 74 48-40 44 34 40-46 80 52v44H0z"/><path class="lake" d="M0 88h212v30H0z"/><path class="wall" d="M84 58h46v32H84z"/><path class="roof" d="m78 60 29-24 29 24z"/><path class="door" d="M101 68h12v22h-12z"/></svg>';
/** A page he looked at: Life keeps its words, lets its picture go, and answers from them days later. */
const FOUND = `<div aria-label="A page is on the computer’s screen. Life keeps its words and lets the picture go. Days later a question about it gets its answer." class="found scene" role="img"><div class="sheet">${LIGHTS}${CABIN}<span class="read"><b>Alder cabin</b></span><span class="read">By the lake, 140 a night</span></div><div class="talk"><p class="me">Which cabin did I like on Tuesday?</p><p class="life">Alder cabin, by the lake. 140 a night.<small>Seen on this PC, Tuesday at 10:40</small></p></div></div>`;
/** The same page while Windows can't read it: its words are blanks, and nothing is answered. */
const UNREAD = `<div aria-label="A page is on the computer’s screen, and its words can’t be read." class="found scene" role="img"><div class="sheet">${LIGHTS}${CABIN}<i class="blank"></i><i class="blank"></i></div></div>`;
/** What each side of a call says, or a blank for what Life can't hear. @param {boolean} isHeard */
const talked = (isHeard) => {
  /** @type {(initial: string, name: string, said: string) => string} */
  const side = (initial, name, said) =>
    `<div${isHeard ? "" : ' class="off"'}><span class="face">${initial}</span><span><small>${name}</small>${isHeard ? said : '<i class="blank"></i>'}</span></div>`;
  return `<div aria-label="${isHeard ? "What two people say in a call, written down." : "A call Life can’t hear."}" class="scene talked" role="img">${side("M", "Mia", "The plumber comes Thursday at nine.")}${side("Y", "You", "I’ll leave the key next door.")}</div>`;
};
/** His computer stuck on a check, solved by a tap on his phone. */
const REACH = `<div aria-label="A computer is stuck on a check. The phone shows it, one tap solves it, and Life carries on." class="reach" role="img"><div class="mac">${LIGHTS}<div class="check"><span class="box"><b>✓</b></span>I’m not a robot</div><div class="line"><span class="a">Life needs you here</span><span class="b">Table booked for 8:00</span></div></div><div class="phone"><p>Your computer needs you</p><div class="mini"><span class="box"><b>✓</b></span>Not a robot</div><div class="tap"></div></div></div>`;

/** Each use: its setting, what Windows can keep from it beside the screen, and its words.
 * @type {Record<UseId, {
 *   isOn: () => boolean | undefined, key: string, lead: string, part: Check | null, privacy: string,
 *   scene: () => string, title: string, without?: [string, string],
 * }>} */
const USES = {
  calls: {
    isOn: () => S.settings.voice?.listensToCalls,
    key: "voice.listensToCalls",
    lead: "What you and they say, written down on this PC.",
    part: "microphone",
    privacy: "Other people on a call aren’t told. Telling them is up to you.",
    scene: () => talked(refused() !== "microphone"),
    title: "Remember your calls",
    // Windows gives a refused app neither side of the call; a Mac still gives the other one.
    without: ["The microphone is off for Life", "No calls are remembered"],
  },
  find: {
    isOn: () =>
      S.settings.screen?.source === "satellite"
        ? false
        : S.settings.screen?.remembersWords,
    key: "screen.remembersWords",
    lead: "Life remembers the words on your screen. Days later, just ask.",
    part: null,
    privacy:
      "Life keeps the words, never pictures. They stay on this PC, and only your AI reads them, to answer you. Password managers are never read.",
    scene: () => (isUnread() ? UNREAD : FOUND),
    title: "Find anything you saw",
  },
  phone: {
    isOn: () => S.settings.host?.screenOnPhone,
    key: "host.screenOnPhone",
    lead: "When something needs you, see your screen on your phone and take care of it there.",
    part: null,
    privacy: "Only your phone can see your screen.",
    scene: () => REACH,
    title: "Use this computer from your phone",
  },
};
/** @type {UseId[]} */
const ORDER = ["find", "calls", "phone"];
const shownUse = () => S.screenUses[S.screenAt] ?? "find";
/** @param {UseId} id */
const missingPart = (id) => {
  const { part } = USES[id];
  return part !== null && S.screenAccess?.[part] !== "done" ? part : null;
};
/** The part of this use Windows still keeps, once he was asked for it. */
function refused() {
  const part = missingPart(shownUse());
  return part !== null && S.screenAsked.includes(part) ? part : null;
}
/** Windows has no text reading for his language yet, which only local "Find anything you saw" needs. */
const isUnread = () =>
  shownUse() === "find" &&
  S.settings.screen?.source !== "satellite" &&
  S.screenUnread !== "";
/** His language's name, as the page says it ("fr-FR": "French"). */
const languageName = () =>
  new Intl.DisplayNames(["en"], { type: "language" }).of(
    S.screenUnread.split("-")[0] ?? ""
  ) ?? S.screenUnread;

/** The foot's answer, and its quiet one while this use is still his to turn on.
 * @returns {{ go: string, skip: string | null }} */
function answers() {
  const id = shownUse();
  const isLast = S.screenAt === S.screenUses.length - 1;
  const on = isAlone() && isLast ? "Done" : "Continue";
  const skip = "Not now";
  if (S.screenSaveFailed) {
    return { go: "Try again", skip };
  }
  if (isUnread()) {
    return {
      "": { go: `Add ${languageName()}`, skip },
      adding: { go: on, skip: null },
      failed: { go: "Try again", skip },
      settings: { go: on, skip: null },
    }[S.screenAdding];
  }
  if (refused() !== null) {
    return { go: on, skip: null };
  }
  if (missingPart(id) === "microphone") {
    return { go: "Allow microphone", skip };
  }
  return USES[id].isOn() === true && missingPart(id) === null
    ? { go: on, skip: null }
    : { go: "Turn it on", skip };
}

/** The sentence while his language is missing. */
function unreadLine() {
  const missing = `our PC can’t read ${esc(languageName())} text yet.`;
  return S.screenAdding === ""
    ? `One thing is missing: y${missing} Windows can add it.`
    : `Y${missing}`;
}

/** What stands under the sentence: what is missing and what it costs, else the promise this use makes. */
function under() {
  const { privacy, without } = USES[shownUse()];
  const part = refused();
  if (isUnread()) {
    const said = {
      "": "Windows asks you to confirm.",
      adding:
        "Windows is adding it. You can go on: Life starts reading by itself once it’s there.",
      failed: "",
      settings:
        "Add it in Windows’ settings. You can go on: Life starts reading by itself once it’s there.",
    }[S.screenAdding];
    return said === ""
      ? whyLine("Windows couldn’t add it. Nothing else is affected.")
      : `<p class="screen-note">${S.screenAdding === "adding" ? '<span class="spin"></span>' : ""}${said}</p>`;
  }
  if (part !== null && without !== undefined) {
    return `<div class="tile screen-asked"><span><b>${without[0]}</b><small>${without[1]}</small></span><button type="button" class="chip sm" data-screen-ask="${part}">Open again</button></div>`;
  }
  return `<div class="priv">${privacy}</div>`;
}

const page = () => {
  const { lead, scene, title } = USES[shownUse()];
  return `${scene()}<h2 class="q reach-title">${title}</h2><p class="lead reach-lead">${isUnread() ? unreadLine() : lead}</p>${under()}${whyLine(S.saveWhy)}`;
};

/**
 * @param {{
 *   busy: (label: string, run: () => Promise<void>) => Promise<void>,
 *   command: (args: string[]) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   json: (out: string) => unknown,
 *   refresh: () => Promise<void>,
 *   writeSetting: (key: string, value: unknown) => Promise<boolean>,
 * }} ctx
 */
export function createComputerScreen(ctx) {
  const { busy, command, draw, finish, go, json, refresh, writeSetting } = ctx;

  /** What Windows allows and can read now; a failed read keeps the last one. */
  async function read() {
    const { code, out } = await command(["computer-screen", "status"]);
    if (code === 0) {
      S.screenAccess = /** @type {ScreenState["screenAccess"]} */ (json(out));
    }
    await readUnread();
  }
  async function readUnread() {
    const { code, out } = await command(["computer-screen", "ocr-status"]);
    if (code === 0) {
      const said = /** @type {{ language?: string, ok?: boolean }} */ (
        json(out)
      );
      S.screenUnread =
        said.ok === false
          ? said.language !== undefined && said.language !== ""
            ? said.language
            : "your language"
          : "";
    }
  }

  /** @param {number} at */
  function show(at) {
    S.screenAt = at;
    S.screenAsked = [];
    S.screenSaveFailed = false;
    S.saveWhy = "";
    draw();
  }
  function showNext() {
    if (S.screenAt + 1 < S.screenUses.length) {
      show(S.screenAt + 1);
    } else if (isAlone()) {
      finish();
    } else {
      go(1);
    }
  }

  /** @param {string} id */
  async function ask(id) {
    S.saveWhy = "";
    S.screenAsked = [
      ...S.screenAsked.filter((asked) => asked !== id),
      /** @type {Check} */ (id),
    ];
    const { code } = await command(["computer-screen", "ask", id]);
    if (code !== 0) {
      S.saveWhy = "Life couldn’t open Windows’ settings. Try again.";
    }
    draw();
  }

  /** Asks Windows to add its text reading for his language, which can take a minute: he can go on meanwhile. */
  async function addLanguage() {
    S.screenAdding = "adding";
    draw();
    const { code, out } = await command([
      "computer-screen",
      "install-ocr",
      S.screenUnread,
    ]);
    const isOpened =
      code === 0 &&
      /** @type {{ status?: string }} */ (json(out)).status ===
        "opened-settings";
    S.screenAdding = code === 0 ? (isOpened ? "settings" : "") : "failed";
    await readUnread();
    // Added, and Windows still says no: it counts only at its next look.
    if (S.screenUnread !== "" && S.screenAdding === "") {
      S.screenAdding = "adding";
    }
    draw();
  }

  /** @param {boolean} isOn */
  async function save(isOn) {
    S.screenSaveFailed = !(await writeSetting(USES[shownUse()].key, isOn));
    if (S.screenSaveFailed) {
      S.saveWhy = "Life couldn’t save your choice. Nothing changed.";
    }
    return !S.screenSaveFailed;
  }

  /** The cream answer: ask what this use still misses, else turn it on and show the next one. */
  async function answered() {
    if (isUnread() && (S.screenAdding === "" || S.screenAdding === "failed")) {
      void addLanguage();
      return;
    }
    await busy("Saving…", async () => {
      const id = shownUse();
      const part = missingPart(id);
      if (part !== null && refused() === null) {
        await ask(part);
        return;
      }
      if (USES[id].isOn() === true || (await save(true))) {
        showNext();
      }
    });
  }

  /** "Not now": in setup this use alone stays off; from Settings, on a computer set up already, nothing changes. */
  const notNow = () =>
    busy("Saving…", async () => {
      if (isAlone() || (await save(false))) {
        showNext();
      }
    });

  /** Back, within the page: the use before this one. False on the first, where Back leaves the page. */
  function back() {
    if (S.screenAt === 0) {
      return false;
    }
    show(S.screenAt - 1);
    return true;
  }

  async function enter() {
    S.screenAdding = "";
    // Which uses it shows rests on whether Life is set up and what he answered before: read first, then chosen once.
    await Promise.all([refresh(), read()]);
    /** @type {UseId[]} */
    const localOrder =
      S.settings.screen?.source === "satellite" ? ["calls", "phone"] : ORDER;
    /** @param {UseId} id */
    const isBroken = (id) =>
      USES[id].isOn() === true &&
      (missingPart(id) !== null || (id === "find" && S.screenUnread !== ""));
    const lists = [
      localOrder.filter(isBroken),
      localOrder.filter((id) => USES[id].isOn() !== true),
      /** @type {UseId[]} */ (["phone"]),
    ];
    // From his settings (or after a Move Life restore): what is on and broken, else what is off, else the last one.
    const filterToBroken = isAlone() || started();
    S.screenUses = filterToBroken
      ? (lists.find((ids) => ids.length > 0) ?? localOrder)
      : localOrder;
    show(
      filterToBroken
        ? 0
        : Math.max(
            0,
            localOrder.findIndex((id) => USES[id].isOn() === undefined)
          )
    );
  }

  return { answered, answers, ask, back, enter, notNow, page, read };
}

export default null;
