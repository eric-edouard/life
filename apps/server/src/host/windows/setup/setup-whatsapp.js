import { readJson } from "./setup-run.js";
import { S } from "./setup-state.js";
import { esc } from "./setup-steps.js";

const button = (action, label) =>
  `<button class="chip" type="button" data-whatsapp="${action}">${label}</button>`;

const link = button("link", "Link WhatsApp");
const pause = button("pause", "Pause");
const unlink = button("unlink", "Unlink");
const cancel = button("cancel", "Cancel linking");

export function whatsappPanel({ state, image, message, uploading }) {
  const [detail, actions] = {
    idle: [
      "Read new text messages by linking this PC, or import a chat without linking.",
      link,
    ],
    starting: ["Connecting to WhatsApp…", button("pause", "Stop")],
    qr: [
      "On your phone, open WhatsApp → Linked devices → Link a device. Scan this code.",
      cancel,
    ],
    connected: [
      "Linked. Life reads new text messages on this PC.",
      pause + unlink,
    ],
    retrying: [
      "WhatsApp lost its connection. Life will retry.",
      pause + unlink,
    ],
    paused: [
      "Live reading is paused. Your saved chats stay in Life.",
      button("sync", "Resume") + unlink,
    ],
    failed: [
      "Life couldn’t connect. Check Linked devices on your phone and try again.",
      link + unlink,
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
  }[state] ?? ["Checking WhatsApp…", ""];
  const code =
    image && state === "qr"
      ? `<img class="qr" alt="WhatsApp linking code" src="data:image/svg+xml,${encodeURIComponent(image)}">`
      : "";
  return `<section class="tile" id="whatsapp"><b>WhatsApp</b><div class="say">${detail}</div>${code}
    <div class="priv">Read only. Life keeps a copy and uses your chosen AI to build memories. Linking connects this PC to WhatsApp. Life never sends messages or marks them read.</div>
    <div class="chips">${actions}${uploading ? "Importing…" : button("import", "Import chat")}</div>
    <input hidden type="file" id="whatsapp-file" accept=".txt,text/plain">
    <div class="priv">For older messages, export a chat without media. Unzip it first and choose the .txt file.</div>
    <div role="status" class="say">${esc(message)}</div></section>`;
}

export function whatsappSetup(draw, visible) {
  const view = { state: "", message: "", image: "", uploading: false };
  let revision = 0;
  let polling = false;
  let timer;
  async function refresh() {
    const current = ++revision;
    const answer = await readJson("/whatsapp", 5000);
    if (current !== revision || !visible()) {
      return;
    }
    view.state = answer?.state ?? "unavailable";
    view.image = answer?.image ?? "";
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
        timer = setTimeout(poll, 2000);
      }
    }
  }
  async function post(action, file) {
    if (file) {
      view.uploading = true;
    }
    revision++;
    view.message = "";
    view.image = "";
    draw();
    try {
      const result = await fetch(`/whatsapp/${action}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${S.key}`,
          ...(file && { "X-File-Name": encodeURIComponent(file.name) }),
        },
        body: file,
        signal: AbortSignal.timeout(file ? 60_000 : 10_000),
      });
      if (file) {
        const answer = await result.json();
        view.message = result.ok
          ? `Chat saved. Life recognized ${answer.imported} messages. Importing the same file again won’t duplicate them.`
          : answer.error;
      } else if (!result.ok) {
        view.message =
          "Life couldn’t change the connection. Check its status and try again.";
      }
      if (result.ok && (file || action === "link" || action === "sync")) {
        const settings = await readJson("/settings");
        if (settings) {
          S.settings = settings;
        }
      }
    } catch {
      view.message =
        "Life couldn’t confirm the result. Check the connection and try again.";
    } finally {
      if (file) {
        view.uploading = false;
      }
      draw();
      await refresh();
    }
  }
  function wire(body) {
    const file = body.querySelector("#whatsapp-file");
    file.onchange = () => {
      const selected = file.files?.[0];
      if (selected) {
        post("import", selected);
      }
    };
    for (const el of body.querySelectorAll("[data-whatsapp]")) {
      el.onclick = () => {
        if (S.busy) {
          return;
        }
        const action = el.dataset.whatsapp;
        if (action === "import") {
          file.click();
        } else {
          post(action);
        }
      };
    }
  }
  return { view, wire, poll };
}
