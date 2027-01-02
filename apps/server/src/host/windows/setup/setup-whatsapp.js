import { esc } from "./setup-agents.js";
import { readJson } from "./setup-run.js";
import { S } from "./setup-state.js";

const NET_MARK = `<span class="net-mark" style="background-image:url('/marks/networks/whatsapp.png')" aria-hidden="true"></span>`;

/** An exported WhatsApp chat, imported without connecting: concise row, detailed export instructions before picking a file, and what came of it.
 * @param {{ expanded?: boolean, message?: string, uploading?: boolean }} view */
export const olderChatsPart = ({ expanded, message, uploading }) =>
  `<section class="tile" id="whatsapp"><div class="move-row"><span class="wa-head">${NET_MARK}<div><b>Older WhatsApp chats</b><small>Import an exported chat file.</small></div></span>${uploading === true ? '<span class="quiet">Importing…</span>' : `<button class="chip sm" type="button" data-whatsapp="import" aria-expanded="${Boolean(expanded)}">${expanded === true ? "Close" : "Import chat"}</button>`}</div>
    ${expanded === true && uploading !== true ? '<div class="row-detail"><div class="say">Export a chat without media in WhatsApp, then choose the .zip or .txt file.</div><div class="priv">Imported chats stay on this PC. What Life reads goes to your chosen AI.</div><div class="chips chips-start"><button class="chip sm primary" type="button" data-whatsapp="choose">Choose export file</button></div></div>' : ""}
    <input hidden type="file" id="whatsapp-file" accept=".txt,.zip,text/plain,application/zip">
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
    expanded: false,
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
        view.expanded = !view.expanded;
        draw();
      };
    }
    const choose = body.querySelector('[data-whatsapp="choose"]');
    if (choose instanceof HTMLElement) {
      choose.onclick = () => {
        if (state.busy !== null && state.busy !== undefined) {
          return;
        }
        file.click();
      };
    }
  }
  return { view, wire };
}

export default null;
