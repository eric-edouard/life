import { esc } from "./setup-agents.js";
import { readJson } from "./setup-run.js";
import { S } from "./setup-state.js";

const NET_MARK = `<span class="net-mark" style="background-image:url('/marks/networks/whatsapp.png')" aria-hidden="true"></span>`;

/** An exported WhatsApp chat, imported without connecting: its button, how to export one, and what came of it.
 * @param {{ message?: string, uploading?: boolean }} view */
export const olderChatsPart = ({ message, uploading }) =>
  `<section class="tile" id="whatsapp"><b class="wa-head">${NET_MARK}Older WhatsApp chats</b><div class="chips">${uploading === true ? "Importing…" : `<button class="chip" type="button" data-whatsapp="import">Import chat</button>`}</div>
    <input hidden type="file" id="whatsapp-file" accept=".txt,text/plain">
    <div class="priv">For older messages, export a chat without media. Unzip it first and choose the .txt file.</div>
    <div role="status" class="say">${esc(message ?? "")}</div></section>`;

/**
 * @param {() => void} draw
 */
export function whatsappSetup(draw) {
  const state =
    /** @type {{ busy: unknown, key: string, settings: Record<string, unknown> }} */ (
      /** @type {unknown} */ (S)
    );
  const view = {
    message: "",
    uploading: false,
  };
  /** @param {File} file */
  async function importFile(file) {
    view.uploading = true;
    view.message = "";
    draw();
    try {
      const result = await fetch("/whatsapp/import", {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.key}`,
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: file,
        signal: AbortSignal.timeout(60_000),
      });
      const answer = /** @type {{ imported?: number, error?: string }} */ (
        /** @type {unknown} */ (await result.json())
      );
      view.message = result.ok
        ? `Chat saved. Life recognized ${answer.imported ?? 0} messages. Importing the same file again won’t duplicate them.`
        : (answer.error ?? "");
      if (result.ok) {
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
      view.uploading = false;
      draw();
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
        void importFile(selected);
      }
    };
    const trigger = body.querySelector('[data-whatsapp="import"]');
    if (trigger instanceof HTMLElement) {
      trigger.onclick = () => {
        if (state.busy !== null && state.busy !== undefined) {
          return;
        }
        file.click();
      };
    }
  }
  return { view, wire };
}
