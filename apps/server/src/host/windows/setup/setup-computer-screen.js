// "Let your computer reach you": his screen on his phone and his calls, one page with one answer that walks through what
// Windows still keeps from Life. Its twin is the Mac's (SetupComputerScreen.swift): what is on stands in the settings and
// in Windows' own answers alone, so a reload goes on exactly where he was.

import { whyLine } from "./setup-agents.js";
import { isAlone, S as setupState } from "./setup-state.js";

/** @typedef {"screen_recording" | "microphone" | "accessibility"} Check */
/** @typedef {{
 *   saveWhy: string,
 *   screenAccess: Record<Check, "done" | "missing" | "refused"> | null,
 *   screenAsked: Check[],
 *   screenTurnedOn: boolean,
 *   settings: {
 *     host?: { screenOnPhone?: boolean },
 *     screen?: { remembersWords?: boolean },
 *     voice?: { listensToCalls?: boolean },
 *   },
 * }} ScreenState */

const S = /** @type {ScreenState} */ (/** @type {unknown} */ (setupState));

/** The page's three parts in the order it asks them: the row's words, the answer that asks it, and what its "off" costs.
 * @type {{ id: Check, line: string, next: string, off: string, title: string }[]} */
const PARTS = [
  {
    id: "screen_recording",
    line: "See your screen from anywhere, and find things again",
    next: "Turn it on",
    off: "Off: no screen on your phone, and no calls remembered",
    title: "Screen and computer sound",
  },
  {
    id: "microphone",
    line: "Remember your side of a call too",
    next: "Next: Microphone",
    // Windows gives a refused app neither side of the call; a Mac still gives the other one.
    off: "Off: no calls remembered",
    title: "Microphone",
  },
  {
    id: "accessibility",
    line: "Click and type from your phone",
    next: "Next: Control",
    off: "Off: your phone shows your screen, but can’t click or type",
    title: "Control",
  },
];

/** What the page promises to remember: his calls, and the words on his screen. */
const remembering = () =>
  /** @type {const} */ ([
    ["voice.listensToCalls", S.settings.voice?.listensToCalls],
    ["screen.remembersWords", S.settings.screen?.remembersWords],
  ]);
const isChosen = () => S.settings.host?.screenOnPhone === true;
/** @param {Check} id */
const isOn = (id) => S.screenAccess?.[id] === "done";
/** The part the answer asks next: missing, and not asked on this visit. A part he left off is never asked twice. */
const nextPart = () =>
  PARTS.find(({ id }) => !(isOn(id) || S.screenAsked.includes(id)));

/** The foot's answer, and its quiet one while something is still his to turn on. */
function answers() {
  const next = isChosen() ? nextPart() : PARTS[0];
  return {
    go: next?.next ?? (isAlone() ? "Done" : "Continue"),
    skip: next === undefined ? null : "Not now",
  };
}

/** One row: ticked once it is on, waiting while he is asked, else off in plain words with its way back.
 * @param {(typeof PARTS)[number]} part */
function row({ id, line, off, title }) {
  const isDone = isChosen() && isOn(id);
  const isAsked = isChosen() && !isDone && S.screenAsked.includes(id);
  const isWaiting = isAsked && S.screenAsked.at(-1) === id;
  const said = isWaiting
    ? "Waiting for you to allow Life…"
    : isAsked
      ? off
      : line;
  const again = isAsked
    ? `<button type="button" class="chip sm" data-screen-ask="${id}">Open again</button>`
    : "";
  return `<li${isDone ? ' class="done"' : ""}><span${isDone ? ' aria-label="On" role="img"' : ' aria-hidden="true"'} class="dot">${isWaiting ? '<span class="spin"></span>' : isDone ? "✓" : ""}</span><span class="tx"><b>${title}</b><small>${said}</small></span>${again}</li>`;
}

/** The scene: his computer stuck on a check, solved by a tap on his phone. Decoration, told in its label. */
const SCENE = `<div aria-label="A computer is stuck on a check. The phone shows it, one tap solves it, and Life carries on." class="reach" role="img"><div class="mac"><div class="lights"><i></i><i></i><i></i></div><div class="check"><span class="box"><b>✓</b></span>I’m not a robot</div><div class="line"><span class="a">Life needs you here</span><span class="b">Table booked for 8:00</span></div></div><div class="phone"><p>Your computer needs you</p><div class="mini"><span class="box"><b>✓</b></span>Not a robot</div><div class="tap"></div></div></div>`;

const page = () =>
  `${SCENE}<h2 class="q reach-title">Let your computer reach you</h2><p class="lead reach-lead">When something needs you, see your screen on your phone and take care of it from there. Life also remembers your calls and what you worked on.</p><ul class="tile reach-rows">${PARTS.map(row).join("")}</ul><div class="priv">Only your phone can see your screen. Life keeps the words, never pictures. They stay on your computer, and only the AI you chose reads them. Other people on a call aren’t told.</div>${whyLine(S.saveWhy)}`;

/**
 * @param {{
 *   busy: (label: string, run: () => Promise<void>) => Promise<void>,
 *   command: (args: string[]) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   json: (out: string) => unknown,
 *   writeSetting: (key: string, value: unknown) => Promise<boolean>,
 * }} ctx
 */
export function createComputerScreen(ctx) {
  const { busy, command, draw, finish, go, json, writeSetting } = ctx;

  /** What Windows allows now; a failed read keeps the last one. */
  async function read() {
    const { code, out } = await command(["computer-screen", "status"]);
    if (code === 0) {
      S.screenAccess = /** @type {ScreenState["screenAccess"]} */ (json(out));
    }
  }

  const leave = () => {
    if (isAlone()) {
      finish();
    } else {
      go(1);
    }
  };

  /** @param {string} id */
  async function ask(id) {
    S.saveWhy = "";
    S.screenAsked = [
      ...S.screenAsked.filter((asked) => asked !== id),
      /** @type {Check} */ (id),
    ];
    const { code, error } = await command(["computer-screen", "ask", id]);
    if (code !== 0) {
      S.saveWhy =
        error === undefined || error === ""
          ? "Life could not open Windows Settings."
          : error;
    }
    draw();
  }

  /** The cream answer: turn it on, ask the next part, or go on with what he allowed. */
  const answered = () =>
    busy("Saving…", async () => {
      if (isChosen() && nextPart() === undefined) {
        // Only his "Turn it on" turns on what it remembers (or setup, where he never answered): a page that was on when
        // it opened leaves both as they are.
        for (const [key, was] of remembering()) {
          const turnsOn =
            isOn("screen_recording") &&
            was !== true &&
            (S.screenTurnedOn || (was === undefined && !isAlone()));
          if (turnsOn && !(await writeSetting(key, true))) {
            return;
          }
        }
        leave();
        return;
      }
      if (!isChosen()) {
        if (!(await writeSetting("host.screenOnPhone", true))) {
          return;
        }
        S.screenTurnedOn = true;
      }
      if (S.screenAccess === null) {
        await read();
      }
      const next = nextPart();
      if (next !== undefined) {
        await ask(next.id);
      }
    });

  /** "Not now": in setup it stays off, all of it; from Settings, on a computer set up already, nothing changes. */
  async function notNow() {
    if (isAlone()) {
      leave();
      return;
    }
    await busy("Saving…", async () => {
      if (!(await writeSetting("host.screenOnPhone", false))) {
        return;
      }
      for (const [key, was] of remembering()) {
        if (was === true && !(await writeSetting(key, false))) {
          return;
        }
      }
      leave();
    });
  }

  async function enter() {
    S.screenAsked = [];
    S.screenTurnedOn = false;
    await read();
    draw();
  }

  return { answered, answers, ask, enter, notNow, page, read };
}

export default null;
