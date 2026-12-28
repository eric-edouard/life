// The voice step: the owner reads one sentence near the pendant, plays what Life heard and says whether it is them. The
// helper says what the step shows (`life voice owner-turns`), the words are the setup catalog's, and nothing is saved
// before "That's me". It reads only while this page is shown, and every command has a time limit.

import pageNow from "../page-clock.js";
import { esc, mark, whyLine } from "./setup-agents.js";
import SETUP_CATALOG from "./setup-catalog.js";
import { json } from "./setup-run.js";
import { elapsedClock } from "./setup-steps.js";

/** @typedef {{ end: number, jobId: string, start: number, text: string, turnIndex: number }} Turn */
/** @typedef {{ id: string, line?: string }} Notice */
/** @typedef {{ code: number, out: string }} Ran */
/** @typedef {{
 *   busy: (label: string, run: () => Promise<void>) => Promise<void>,
 *   command: (args: string[], input: undefined, onLine: undefined, signal: AbortSignal) => Promise<Ran>,
 *   draw: () => void,
 *   leave: () => void,
 *   open: (step: string) => void,
 *   shown: () => string
 * }} VoiceStepDeps */

const WORDS = SETUP_CATALOG.teachVoice;
/** @type {Record<string, { button?: string, isListening: boolean, lead: string, title: string } | undefined>} */
const NOTICES = WORDS.notices;
const POLL_MS = 3000;
/** Past the helper's own limits (`teach-owner-voice.ts`). */
const TURNS_LIMIT_MS = 60_000;
const COMMAND_LIMIT_MS = 45_000;

/** @param {string} words */
const onThisPc = (words) => esc(words.replace("{computer}", "PC"));
/** @param {string} title @param {string} lead */
const headOf = (title, lead) =>
  `${mark()}<h2 class="q">${esc(title)}</h2><p class="lead">${esc(lead)}</p>`;
/** @param {string} words @param {number} since */
const waitOf = (words, since) =>
  `<div class="wait"><span class="spin"></span><span>${esc(words)}</span>${elapsedClock(since)}</div>`;
const SENTENCE = `<div class="big">“${esc(WORDS.sentence)}”</div>`;
const PLAY =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>';
/** @param {Turn} turn */
const keyOf = (turn) => `${turn.jobId}:${turn.turnIndex}`;

/** @param {VoiceStepDeps} deps */
export function voiceStep({ busy, command, draw, leave, open, shown }) {
  const view = {
    /** He heard the clip shown: only then can he say it is him. */
    isPlayed: false,
    /** @type {Notice | null} */
    notice: null,
    /** @type {"listen" | "confirm" | "known"} */
    screen: "listen",
    /** When the wait shown began. */
    waitingSince: 0,
    /** @type {Turn | null} */
    turn: null,
    why: "",
  };
  /** From when a sentence counts: only what is said after it is ever offered. */
  let since = 0;
  /** Each listen's own number: an answer asked for by an earlier one is dropped. */
  let listen = 0;
  /** Turns answered "Not me", or refused: never offered again. @type {Set<string>} */
  let refused = new Set();
  /** Why his last yes was refused, shown until something newer is heard. @type {Notice | null} */
  let refusal = null;
  let isPolling = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {HTMLAudioElement | undefined} */
  let audio;

  const isShown = () => shown() === "voice";
  const isListening = () =>
    isShown() && !document.hidden && view.screen === "listen";
  /** @param {string[]} args @param {number} limit */
  const run = (args, limit) =>
    command(
      ["voice", ...args],
      undefined,
      undefined,
      AbortSignal.timeout(limit)
    );

  /** @param {Notice | null} notice */
  function notify(notice) {
    if (notice?.id !== view.notice?.id) {
      view.waitingSince = pageNow();
    }
    view.notice = notice;
  }

  /** @param {Notice | null} [why] */
  function startListening(why = null) {
    listen += 1;
    audio?.pause();
    audio = undefined;
    since = pageNow();
    refusal = why;
    Object.assign(view, {
      isPlayed: false,
      notice: why,
      screen: "listen",
      turn: null,
      waitingSince: since,
      why: "",
    });
    draw();
    void poll();
  }

  function enter() {
    refused = new Set();
    startListening();
  }

  /** @param {Turn} turn @param {number} asked */
  async function offer(turn, asked) {
    const { code, out } = await run(
      ["owner-clip", turn.jobId, String(turn.turnIndex)],
      COMMAND_LIMIT_MS
    );
    if (asked !== listen) {
      return;
    }
    const clip = /** @type {{ wav: string } | null} */ (json(out));
    if (code !== 0 || clip === null) {
      notify({ id: "no_audio" });
      return;
    }
    audio = new Audio(`data:audio/wav;base64,${clip.wav}`);
    view.turn = turn;
    view.screen = "confirm";
  }

  async function read() {
    const asked = listen;
    const { code, out } = await run(
      ["owner-turns", new Date(since).toISOString()],
      TURNS_LIMIT_MS
    );
    if (asked !== listen || !isShown()) {
      return;
    }
    const found =
      /** @type {{ candidates: Turn[], notice: Notice | null, state: string } | null} */ (
        code === 0 ? json(out) : null
      );
    if (found === null) {
      notify({ id: "unread" });
      return;
    }
    if (found.state === "ready") {
      view.screen = "known";
      return;
    }
    const turn = found.candidates.find((t) => !refused.has(keyOf(t)));
    if (turn) {
      await offer(turn, asked);
      return;
    }
    notify(found.notice ?? refusal);
  }

  async function poll() {
    clearTimeout(timer);
    if (isPolling || !isListening()) {
      return;
    }
    isPolling = true;
    try {
      await read();
    } finally {
      isPolling = false;
      if (isShown()) {
        draw();
      }
      if (isListening()) {
        timer = setTimeout(() => {
          void poll();
        }, POLL_MS);
      }
    }
  }
  document.addEventListener("visibilitychange", () => {
    void poll();
  });

  /** "Not me", or Back from the clip: nothing is saved, and the next sentence is waited for. */
  function refuse() {
    if (view.turn) {
      refused.add(keyOf(view.turn));
    }
    startListening();
  }

  async function confirm() {
    const { turn } = view;
    if (turn === null || !view.isPlayed) {
      return;
    }
    audio?.pause();
    const { end, jobId, start, turnIndex } = turn;
    const { code, out } = await run(
      ["owner-confirm", JSON.stringify({ end, jobId, start, turnIndex })],
      COMMAND_LIMIT_MS
    );
    if (view.turn !== turn) {
      return;
    }
    const saved =
      /** @type {{ reason: string | null, state: string } | null} */ (
        json(out)
      );
    if (code !== 0 || saved === null) {
      view.why = WORDS.notSaved;
    } else if (saved.state === "added") {
      view.screen = "known";
    } else {
      refused.add(keyOf(turn));
      startListening({ id: saved.reason ?? "no_audio" });
    }
  }

  function page() {
    if (view.screen === "known") {
      const { label, lead, title, value } = WORDS.known;
      return `${headOf(title, lead)}<div class="tile"><div class="kv"><span>${esc(label)}</span><b class="ok">${onThisPc(value)}</b></div></div>`;
    }
    if (view.screen === "confirm") {
      const { heard, lead, play, title } = WORDS.confirm;
      return `${headOf(title, lead)}<div class="tile"><div class="clip"><button type="button" class="play" aria-label="${esc(play)}" data-play-voice>${PLAY}</button><div class="say">“${esc(view.turn?.text ?? "")}”</div></div><div class="hint">${esc(heard)}</div></div>${whyLine(view.why)}`;
    }
    const notice = view.notice && NOTICES[view.notice.id];
    if (notice) {
      const again = notice.isListening
        ? `<div class="tile">${SENTENCE}</div>${waitOf(WORDS.listen.again, view.waitingSince)}`
        : notice.button !== undefined
          ? '<div class="tile"><div class="move-row"><div><b>Transcription</b><small>Choose where to process recordings.</small></div><button type="button" class="chip sm primary" data-voice-setup>Set up</button></div></div><div class="hint">You’ll come back here to teach Life your voice.</div>'
          : "";
      return `${headOf(notice.title, notice.lead.replace("{line}", view.notice?.line ?? ""))}${again}`;
    }
    const { hint, lead, title, wait, waiting } = WORDS.listen;
    return `${headOf(title, lead)}<div class="tile"><div class="hint">${esc(hint)}</div>${SENTENCE}</div>${waitOf(waiting, view.waitingSince)}<div class="hint">${onThisPc(wait)}</div>`;
  }

  /** The cream answer, and the quiet one beside it. */
  function answers() {
    if (view.screen === "known") {
      return { go: WORDS.known.answer, isOff: false, skip: null };
    }
    return view.screen === "confirm"
      ? {
          go: WORDS.confirm.yes,
          isOff: !view.isPlayed,
          skip: WORDS.confirm.no,
        }
      : {
          go: (view.notice && NOTICES[view.notice.id]?.button) ?? null,
          isOff: false,
          skip: WORDS.listen.skip,
        };
  }

  /** Plays the clip from its start; one that can't be played is waited for again, as on the Mac. */
  async function play() {
    const { turn } = view;
    if (!(audio && turn)) {
      return;
    }
    audio.currentTime = 0;
    const isPlaying = await audio.play().then(
      () => true,
      () => false
    );
    if (view.turn !== turn || !isShown()) {
      return;
    }
    if (isPlaying) {
      view.isPlayed = true;
      draw();
    } else {
      refused.add(keyOf(turn));
      startListening({ id: "no_audio" });
    }
  }

  /** A tap on one of the page's own buttons, or on the foot's. True when it was the step's to take.
   * @param {HTMLButtonElement} button */
  function tap(button) {
    if (button.dataset.playVoice !== undefined) {
      void play();
    } else if (button.dataset.voiceSetup !== undefined) {
      open("langs");
    } else if (button.id === "back" || button.id === "skip") {
      if (view.screen === "confirm") {
        refuse();
      } else {
        leave();
      }
    } else if (button.id !== "go") {
      return false;
    } else if (view.screen === "confirm") {
      void busy("Saving…", confirm);
    } else if (view.screen === "known") {
      leave();
    } else {
      open("langs");
    }
    return true;
  }

  /** @type {Promise<void> | undefined} */
  let offering;
  /** After pairing, or once voice is set up: this step when Life doesn't know his voice, else `otherwise`. The page he is
   * on stays until Life has said which.
   * @param {() => void} otherwise */
  function offerOr(otherwise) {
    const from = shown();
    offering ??= (async () => {
      const { code, out } = await run(["owner-state"], COMMAND_LIMIT_MS);
      const known = /** @type {{ isKnown: boolean } | null} */ (json(out));
      if (shown() !== from) {
        return;
      }
      if (code === 0 && known?.isKnown === false) {
        open("voice");
      } else {
        otherwise();
      }
    })().finally(() => {
      offering = undefined;
    });
    return offering;
  }

  /** The step left: its clip stops and nothing more is read. */
  function stop() {
    listen += 1;
    clearTimeout(timer);
    audio?.pause();
  }

  return { answers, enter, offerOr, page, stop, tap, view };
}

export default null;
