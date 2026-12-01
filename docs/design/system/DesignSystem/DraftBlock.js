// DraftBlock (DesignSystem/DraftBlock.swift): the chat a draft goes into. Its head (initials, name, app, the arrow that
// opens the chat), the chat's last messages, then the draft in the app's sent colour, dashed until sent, with the file
// it sends. Props: the card's `MessageDraft` (`to`, `text`, `channel`, `file`) with its `recent` messages (an
// `{unrelated: n}` among them is one quiet count), plus `why`, one line under the head, and `face`, their picture. Only the chat strip takes its network's own colour (ChatLook).
import { uiCopy } from "../ui-copy.js";
import { esc, MARK } from "../parts.js";

const APPS = {
  imessage: ["Messages", "100,176,255", "#0b84ff", 18, 6],
  instagram: ["Instagram", "232,220,255", "linear-gradient(135deg,#7a3cf7,#2f6bff)", 20, 6],
  line: ["LINE", "6,199,85", "#06c755", 16, 4],
  mail: ["Mail", "255,248,234", "var(--fg)", 16, 4],
  messenger: ["Messenger", "8,102,255", "#0866ff", 18, 5],
  telegram: ["Telegram", "106,179,243", "#2b5278", 14, 4],
  whatsapp: ["WhatsApp", "6,207,156", "#005c4b", 12, 3],
};

// An instant as its time; a time already in words ("Tue 21:14") as given.
const timeOf = (at) => {
  const d = new Date(at ?? "");
  return Number.isNaN(d.getTime()) ? (at ?? "") : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
};

const fileOf = (file) => file
  ? `<span class="cb-cfile">${MARK.doc}${esc(typeof file === "string" ? file.split("/").pop() : file.name)}</span>`
  : "";

// A named mention is a complete word in the exact draft. Preserve all other characters, including raw markup.
const wordsOf = (text = "", mentions = []) => {
  let rest = text, html = "";
  for (const { name } of mentions) {
    const word = "@" + name;
    let i = rest.indexOf(word);
    while (i >= 0 && /[\p{L}\p{N}_]/u.test(rest[i + word.length] ?? "")) i = rest.indexOf(word, i + 1);
    if (i < 0) break;
    html += esc(rest.slice(0, i)) + `<strong>${esc(word)}</strong>`;
    rest = rest.slice(i + word.length);
  }
  return html + esc(rest);
};

const owner = (sender) => ["me", "person:me"].includes(sender?.ref);

export function render({ cc, channel = "whatsapp", delivery, face, file, from, mentions, openUrl, quoted, reaction, recent = [], subject, text, to, why }) {
  const [app, rgb, sentFill, radius, tail] = Object.hasOwn(APPS, channel) ? APPS[channel] : [channel, "255,248,234", "var(--fg)", 16, 4];
  const initials = to.split(/\s+/).map((w) => w.charAt(0)).join("").slice(0, 2);
  const group = new Set(recent.filter((m) => m.sender && !owner(m.sender)).map((m) => m.sender.ref)).size > 1;
  const message = (m, i) => {
    if (m.unrelated) {
      return `<div class="cb-cn">${esc(m.unrelated)} unrelated message${m.unrelated > 1 ? "s" : ""}</div>`;
    }
    const before = recent[i-1];
    const date = new Date(m.at);
    const day = before?.at && !Number.isNaN(date.getTime()) && new Date(before.at).toDateString() !== date.toDateString()
      ? `<span class="cb-cn">${esc(date.toLocaleDateString("en-GB", {weekday:"short", day:"numeric", month:"short"}))}</span>` : "";
    const sender = group && !owner(m.sender) && m.sender?.name && (day || before?.sender?.ref !== m.sender.ref)
      ? `<b class="cb-sender">${esc(m.sender.name.split(" ")[0])}</b>` : "";
    return `${day}${sender}<div class="cb-cm ${owner(m.sender) ? "cb-cu" : "cb-ci"}">${fileOf(m.file)}${esc(m.text)}<span class="cb-ca">${esc(timeOf(m.at))}</span></div>`;
  };
  const linked = openUrl && /^(https?:|tg:|whatsapp:|line:|sms:|mailto:|instagram:|fb-messenger:)/i.test(openUrl);
  const arrow = linked ? `<a class="cb-co" href="${esc(openUrl)}" aria-label="${esc(uiCopy.openChat(app))}">${MARK.open}</a>` : "";
  const head = `<div class="cb-ch"><span class="cb-cf">${face ? `<img alt="" src="${esc(face)}">` : esc(initials)}</span><span class="cb-cw2"><b>${esc(to)}</b><small>${esc(app)}</small></span>${arrow}</div>${why ? `<p class="cb-cwhy">${esc(why)}</p>` : ""}`;
  const sent = delivery === "handed" || delivery === "sent";
  const bubble = (content) => content ? `<div class="cb-cm cb-cu ${sent ? "cb-sent" : "cb-cd"}">${content}</div>` : "";
  const quote = quoted ? `<blockquote>${esc(quoted.sender)} · ${esc(quoted.text)}</blockquote>` : "";
  const words = wordsOf(text ?? "", mentions);
  const status = { handed: "✓", sent: "✓✓", mayHaveGone: "May have gone" }[delivery] ?? "";
  let content;
  if (from) {
    const fields = [["From", from], ["To", to], ["Cc", cc], ["Subject", subject]]
      .filter(([, value]) => value).map(([label, value]) => `<div>${label} · ${esc(value)}</div>`).join("");
    const previous = recent.at(-1) ?? quoted;
    const thread = previous ? `<p>${esc(previous.sender?.name ?? previous.sender)} · ${esc(previous.text)}</p>` : "";
    content = thread + bubble(fields + words + fileOf(file));
  } else {
    const draft = channel === "imessage" && file && words ? bubble(fileOf(file)) + bubble(words)
      : bubble([subject && `<b>${esc(subject)}</b>`, quote, esc(reaction), words, fileOf(file)].filter(Boolean).join(" "));
    content = `<div class="cb-cl"><div class="cb-cll">${recent.map(message).join("")}${draft}</div></div>`;
  }
  return `<div class="cb-cc" style="--app:${rgb};--sent-fill:${sentFill};--bubble-radius:${radius}px;--tail:${tail}px">${head}${content}${status ? `<small class="cb-ca">${status}</small>` : ""}</div>`;
}
