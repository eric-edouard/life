// DraftBlock (DesignSystem/DraftBlock.swift): the chat a draft goes into. Its head (initials, name, app, the arrow that
// opens the chat), the chat's last messages, then the draft in the app's sent colour, dashed until sent, with the file
// it sends. Props: the card's `MessageDraft` (`to`, `text`, `channel`, `file`) with its `recent` messages (an
// `{unrelated: n}` among them is one quiet count), plus `why`, one line under the head, and `face`, their picture. Only the chat strip takes its network's own colour (ChatLook).
// Inputs: channel, face, file, recent, text, to, why
import { esc, MARK } from "../parts.js";

const APPS = {
  imessage: ["Messages", "10,132,255"],
  instagram: ["Instagram", "214,41,118"],
  line: ["LINE", "6,199,85"],
  mail: ["Mail", "255,248,234"],
  messenger: ["Messenger", "0,132,255"],
  telegram: ["Telegram", "42,171,238"],
  whatsapp: ["WhatsApp", "37,211,102"],
};

// An instant as its time; a time already in words ("Tue 21:14") as given.
const timeOf = (at) => {
  const d = new Date(at ?? "");
  return Number.isNaN(d.getTime()) ? (at ?? "") : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
};

export function render({ channel = "whatsapp", face, file, recent = [], text, to, why }) {
  const [app, rgb] = APPS[channel] ?? [channel, "255,248,234"];
  const initials = to.split(/\s+/).map((w) => w.charAt(0)).join("").slice(0, 2);
  const message = (m) => {
    if (m.unrelated) {
      return `<div class="cb-cn">${m.unrelated} unrelated message${m.unrelated > 1 ? "s" : ""}</div>`;
    }
    const mine = m.sender?.ref === "me";
    return `<div class="cb-cm ${mine ? "cb-cu" : "cb-ci"}">${esc(m.text)}<span class="cb-ca">${timeOf(m.at)}</span></div>`;
  };
  const sends = file ? `<span class="cb-cfile">${MARK.doc}${esc(file.split("/").pop())}</span>` : "";
  return `<div class="cb-cc" style="--app:${rgb}"><div class="cb-ch"><span class="cb-cf">${face ? `<img alt="" src="${esc(face)}">` : esc(initials)}</span><span class="cb-cw2"><b>${esc(to)}</b><small>${esc(app)}</small></span><a class="cb-co" href="#" aria-label="Open the chat in ${esc(app)}">${MARK.open}</a></div>${why ? `<p class="cb-cwhy">${esc(why)}</p>` : ""}<div class="cb-cl"><div class="cb-cll">${recent.map(message).join("")}${text || file ? `<div class="cb-cm cb-cu cb-cd">${esc(text ?? "")}${sends}</div>` : ""}</div></div></div>`;
}
