import { esc } from "./setup-agents.js";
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

/**
 * @param {{ state: string, message?: string, uploading?: boolean }} panel
 */
export function whatsappPanel({ state, message, uploading }) {
  const [detail, actions] = PANEL_COPY[state] ?? ["Checking WhatsApp…", ""];
  return `<section class="tile" id="whatsapp"><b class="wa-head"><span class="net-mark" style="background-image:url('/marks/networks/whatsapp.png')" aria-hidden="true"></span>WhatsApp</b><div class="say">${detail}</div>
    <div class="priv">Life keeps a copy and uses your chosen AI to build memories.</div>
    <div class="chips">${actions}${uploading === true ? "Importing…" : button("import", "Import chat")}</div>
    <input hidden type="file" id="whatsapp-file" accept=".txt,text/plain">
    <div class="priv">For older messages, export a chat without media. Unzip it first and choose the .txt file.</div>
    <div role="status" class="say">${esc(message ?? "")}</div></section>`;
}

/**
 * @param {() => void} draw
 * @param {() => boolean} visible
 */
export function whatsappSetup(draw, visible) {
  const state =
    /** @type {{ busy: unknown, key: string, settings: Record<string, unknown> }} */ (
      /** @type {unknown} */ (S)
    );
  const view = { state: "", message: "", uploading: false };
  let revision = 0;
  let polling = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  async function refresh() {
    const current = ++revision;
    const answer = /** @type {{ state?: string } | null} */ (
      /** @type {unknown} */ (await readJson("/whatsapp", 5000))
    );
    if (current !== revision || !visible()) {
      return;
    }
    view.state = answer?.state ?? "unavailable";
    draw();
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
      if (
        result.ok &&
        (file !== undefined || action === "sync")
      ) {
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
        } else if (action !== undefined) {
          void post(action);
        }
      };
    }
  }
  return { view, wire, poll };
}
