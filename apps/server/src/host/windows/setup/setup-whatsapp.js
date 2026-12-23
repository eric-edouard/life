import { esc, whyLine } from "./setup-agents.js";
import { readJson } from "./setup-run.js";
import { S } from "./setup-state.js";

/**
 * @param {string} action
 * @param {string} label
 */
const button = (action, label) =>
  `<button class="chip" type="button" data-whatsapp="${action}">${label}</button>`;

const pause = button("pause", "Pause");
const unlink = button("unlink", "Unlink");

/** @type {Record<string, [string, string]>} */
const PANEL_COPY = {
  idle: [
    "Connect WhatsApp in Messaging, or import a chat here without connecting.",
    "",
  ],
  starting: ["Connecting to WhatsApp…", button("pause", "Stop")],
  connected: [
    "Linked. Life reads new text messages on this PC.",
    pause + unlink,
  ],
  retrying: ["WhatsApp lost its connection. Life will retry.", pause + unlink],
  paused: [
    "Live reading is paused. Your saved chats stay in Life.",
    button("sync", "Resume") + unlink,
  ],
  failed: [
    "The old link stopped. Connect WhatsApp in Messaging; your saved chats stay.",
    button("sync", "Try again") + unlink,
  ],
  unlinking: ["Unlinking this PC…", ""],
  "unlink-failed": [
    "Reading stopped. Unlink on your phone in WhatsApp → Linked devices, or try again.",
    unlink,
  ],
  unavailable: [
    "Life couldn’t check WhatsApp. You can continue and try later.",
    "",
  ],
};

const NET_MARK = `<span class="net-mark" style="background-image:url('/marks/networks/whatsapp.png')" aria-hidden="true"></span>`;

/** An exported chat, with no link needed: its button after `actions`, how to export one, and what came of it.
 * @param {{ message?: string, uploading?: boolean }} view @param {string} [actions] */
const importPart = ({ message, uploading }, actions = "") =>
  `<div class="chips">${actions}${uploading === true ? "Importing…" : button("import", "Import chat")}</div>
    <input hidden type="file" id="whatsapp-file" accept=".txt,text/plain">
    <div class="priv">For older messages, export a chat without media. Unzip it first and choose the .txt file.</div>
    <div role="status" class="say">${esc(message ?? "")}</div>`;

/** @param {{ message?: string, uploading?: boolean }} view */
export const olderChatsPart = (view) =>
  `<section class="tile" id="whatsapp"><b class="wa-head">${NET_MARK}Older WhatsApp chats</b>${importPart(view)}</section>`;

/** What to say when his answer wasn't taken, by the server's status (`WhatsappAccountAnswer`).
 * @type {Record<number, string | undefined>} */
const ACCOUNT_WHY = {
  409: "Life couldn’t take that answer yet. Check the number, then answer again.",
  502: "Life couldn’t sign that account out. Try again.",
};
const ACCOUNT_UNSURE =
  "Life couldn’t confirm your answer. Check the number, then answer again.";

/** How long a taken answer may still be asked about: the archive saves it a moment after. Then it wasn't saved. */
const ANSWER_SAVED_MS = 8000;

/** The one question of the move to the bridge, while nothing else proves the account.
 * @param {{ account: string, accountWhy: string, isAnswering: boolean }} view */
export function whatsappQuestion({ account, accountWhy, isAnswering }) {
  if (account === "") {
    return "";
  }
  const off = isAnswering ? " disabled" : "";
  const choice = (/** @type {string} */ action, /** @type {string} */ label) =>
    `<button class="chip" type="button" data-whatsapp="${action}"${off}>${label}</button>`;
  return `<section class="tile" id="whatsapp-account"><b class="wa-head">${NET_MARK}Are your saved WhatsApp chats from this account?</b><div class="big">${esc(account)}</div><div class="say">No keeps your saved chats and signs this account out, so you can connect the right one.</div><div class="chips">${choice("same", "Yes")}${choice("other", "No")}</div>${whyLine(accountWhy)}</section>`;
}

/**
 * @param {{ state: string, message?: string, uploading?: boolean }} panel
 */
export function whatsappPanel({ state, message, uploading }) {
  const [detail, actions] = PANEL_COPY[state] ?? ["Checking WhatsApp…", ""];
  return `<section class="tile" id="whatsapp"><b class="wa-head">${NET_MARK}WhatsApp</b><div class="say">${detail}</div>
    <div class="priv">Life keeps a copy and uses your chosen AI to build memories.</div>
    ${importPart({ message, uploading }, actions)}</section>`;
}

/**
 * @param {() => void} draw
 * @param {() => boolean} visible
 * @param {() => Promise<void>} readRows his answer may have signed the account out
 */
export function whatsappSetup(draw, visible, readRows) {
  const state =
    /** @type {{ busy: unknown, key: string, settings: Record<string, unknown> }} */ (
      /** @type {unknown} */ (S)
    );
  const view = {
    /** The number the account question shows, "" while nothing is asked. */
    account: "",
    accountWhy: "",
    canMove: false,
    isAnswering: false,
    message: "",
    state: "",
    uploading: false,
  };
  /** The number he answered for, and when: a read that still asks about it soon after is behind, not a new question. */
  let answered = "";
  let answeredAt = 0;
  let revision = 0;
  let polling = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  async function refresh() {
    const current = ++revision;
    const answer =
      /** @type {{ account?: { number: string }, canMove?: true, state?: string } | null} */ (
        /** @type {unknown} */ (await readJson("/whatsapp", 5000))
      );
    if (current !== revision || !visible()) {
      return;
    }
    view.state = answer?.state ?? "unavailable";
    // An unread answer changes no question and no row.
    if (answer !== null) {
      const number = answer.account?.number ?? "";
      if (number !== answered) {
        answered = "";
      }
      if (number === "") {
        view.accountWhy = "";
      } else if (
        number === answered &&
        performance.now() - answeredAt > ANSWER_SAVED_MS
      ) {
        answered = "";
        view.accountWhy = ACCOUNT_UNSURE;
      }
      view.account = answered === "" ? number : "";
      view.canMove = answer.canMove === true;
    }
    draw();
  }
  /** His Yes or No about the number shown. @param {boolean} same */
  async function answerAccount(same) {
    const number = view.account;
    if (number === "" || view.isAnswering) {
      return;
    }
    Object.assign(view, { accountWhy: "", isAnswering: true });
    draw();
    const status = await fetch("/whatsapp/account", {
      body: JSON.stringify({ number, same }),
      headers: {
        authorization: `Bearer ${state.key}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.timeout(60_000),
    }).then(
      (reply) => reply.status,
      () => 0
    );
    const isTaken = status === 204;
    if (isTaken) {
      answered = number;
      answeredAt = performance.now();
      view.account = "";
    }
    Object.assign(view, {
      accountWhy: isTaken ? "" : (ACCOUNT_WHY[status] ?? ACCOUNT_UNSURE),
      isAnswering: false,
    });
    draw();
    await refresh();
    await readRows();
  }
  async function poll() {
    if (polling || !visible()) {
      return;
    }
    clearTimeout(timer);
    polling = true;
    try {
      await refresh();
    } finally {
      polling = false;
      if (visible()) {
        timer = setTimeout(() => {
          void poll();
        }, 2000);
      }
    }
  }
  /**
   * @param {string} action
   * @param {File} [file]
   */
  async function post(action, file) {
    if (file !== undefined) {
      view.uploading = true;
    }
    revision++;
    view.message = "";
    draw();
    try {
      const result = await fetch(`/whatsapp/${action}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.key}`,
          ...(file !== undefined
            ? { "X-File-Name": encodeURIComponent(file.name) }
            : {}),
        },
        body: file,
        signal: AbortSignal.timeout(file !== undefined ? 60_000 : 10_000),
      });
      if (file !== undefined) {
        const answer = /** @type {{ imported?: number, error?: string }} */ (
          /** @type {unknown} */ (await result.json())
        );
        view.message = result.ok
          ? `Chat saved. Life recognized ${answer.imported ?? 0} messages. Importing the same file again won’t duplicate them.`
          : (answer.error ?? "");
      } else if (!result.ok) {
        view.message =
          "Life couldn’t change the connection. Check its status and try again.";
      }
      if (result.ok && (file !== undefined || action === "sync")) {
        const settings = /** @type {Record<string, unknown> | null} */ (
          /** @type {unknown} */ (await readJson("/settings"))
        );
        if (settings !== null) {
          state.settings = settings;
        }
      }
    } catch {
      view.message =
        "Life couldn’t confirm the result. Check the connection and try again.";
    } finally {
      if (file !== undefined) {
        view.uploading = false;
      }
      draw();
      await refresh();
    }
  }
  /** @param {HTMLElement} body */
  function wire(body) {
    const file = body.querySelector("#whatsapp-file");
    if (!(file instanceof HTMLInputElement)) {
      return;
    }
    file.onchange = () => {
      const selected = file.files?.[0];
      if (selected !== undefined) {
        void post("import", selected);
      }
    };
    for (const el of body.querySelectorAll("[data-whatsapp]")) {
      if (!(el instanceof HTMLElement)) {
        continue;
      }
      el.onclick = () => {
        if (state.busy !== null && state.busy !== undefined) {
          return;
        }
        const action = el.dataset.whatsapp;
        if (action === "import") {
          file.click();
        } else if (action === "same" || action === "other") {
          void answerAccount(action === "same");
        } else if (action !== undefined) {
          void post(action);
        }
      };
    }
  }
  return { view, wire, poll };
}
