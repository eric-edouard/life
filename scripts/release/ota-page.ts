// The install page (copied beside the page's server, `ota-server.ts`): one screen that says where his iPhone stands
// against the newest build and carries an install from tap to the app's own first report. Its state comes from
// `ota-view.ts`; the page's script embeds that as written and only draws what it returns. Life's look: black and
// cream, DM Sans for display, quiet fills, no borders (`assets/brand/tokens.css`, the `life-design` skill).

import { EMBEDDED_SCRIPT } from "./ota-view";

const PAGE_VERSION = /const PAGE = "(?<version>[^"]+)"/u;

const PAGE_STYLE = `
@font-face { font-family: "DM Sans"; src: url("/assets/DMSans.ttf") format("truetype"); font-weight: 200 800; font-display: swap; }
:root {
  color-scheme: light dark;
  --bg: light-dark(#f3f4f5, #000000); --fg: light-dark(#0d0e11, #fff8ea);
  --muted: light-dark(#57544f, #8a867e); --flag: light-dark(#b3412b, #f0896f);
  --ok: light-dark(#2c7a4b, #78b88a); --ai: light-dark(#33468f, #9aa8ec); --on: light-dark(#f3f4f5, #000000);
  --wash: color-mix(in srgb, var(--fg) 5%, transparent); --tint: color-mix(in srgb, var(--fg) 10%, transparent);
  --display: "DM Sans", -apple-system, system-ui, sans-serif; --text: -apple-system, system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, monospace;
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; color: var(--fg); background: var(--bg); font: 15px/1.45 var(--text); -webkit-font-smoothing: antialiased;
  padding: max(28px, env(safe-area-inset-top)) 20px max(36px, env(safe-area-inset-bottom)); }
main { max-width: 440px; margin: 0 auto; display: grid; gap: 24px; }
header { display: flex; align-items: center; gap: 14px; }
header img { width: 56px; height: 56px; border-radius: 13px; }
header h1 { font: 650 26px/1.1 var(--display); letter-spacing: -0.01em; margin: 0; }
header p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
.stage { background: var(--wash); border-radius: 22px; padding: 22px 20px 20px; display: grid; gap: 6px; }
.stage .title { font: 600 34px/1.08 var(--display); letter-spacing: -0.02em; margin: 0; display: flex; align-items: center; gap: 10px; }
.stage[data-tone="ok"] .tick { color: var(--ok); }
.stage[data-tone="flag"] .title::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: var(--flag); flex: none; }
.stage .detail { margin: 0; color: color-mix(in srgb, var(--fg) 70%, transparent); font-size: 15px; font-variant-numeric: tabular-nums; }
.stage .title { font-variant-numeric: tabular-nums; }
.tick { width: 28px; height: 28px; flex: none; }
.button { position: relative; overflow: hidden; display: block; margin-top: 14px; min-height: 52px; border-radius: 999px; text-align: center;
  font: 600 17px/52px var(--text); text-decoration: none; color: var(--on); background: var(--fg); padding: 0 28px; -webkit-tap-highlight-color: transparent; }
.button.quiet { color: var(--fg); background: var(--tint); }
.button:active { opacity: 0.8; }
.meter { margin-top: 12px; height: 6px; border-radius: 999px; background: var(--tint); overflow: hidden; }
.meter span { display: block; height: 100%; width: 0; background: var(--fg); border-radius: 999px; transition: width 0.4s ease; }
.meter.wait span { width: 30%; animation: wait 1.4s ease-in-out infinite alternate; opacity: 0.5; }
@keyframes wait { from { transform: translateX(-10%); } to { transform: translateX(240%); } }
.next { background: var(--wash); border-radius: 18px; padding: 14px 16px 16px; }
.next p { margin: 0; font-weight: 600; } .next small { display: block; color: var(--muted); font-size: 13px; font-weight: 400; margin-top: 2px; font-variant-numeric: tabular-nums; }
.next[data-tone="flag"] p { color: var(--flag); } .next[data-tone="flag"] small { color: var(--muted); }
.steps { display: flex; gap: 4px; margin-top: 12px; }
.steps i { flex: 1; height: 6px; border-radius: 999px; background: var(--tint); }
.steps i.done { background: var(--fg); } .steps i.now { background: var(--fg); animation: now 1.6s ease-in-out infinite alternate; }
@keyframes now { from { opacity: 0.25; } to { opacity: 0.75; } }
.facts { display: flex; align-items: center; gap: 8px; }
.fact { flex: 1; min-width: 0; display: grid; gap: 2px; padding: 12px 14px; background: var(--wash); border-radius: 18px; font-size: 15px; }
.fact span { color: var(--muted); font-size: 13px; }
.fact b { font-weight: 600; font-variant-numeric: tabular-nums; }
.fact small { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arrow { flex: none; width: 18px; height: 18px; color: var(--muted); }
.flow { display: flex; align-items: center; gap: 6px; margin-top: 12px; font-size: 13px; color: var(--muted); }
.flow span { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.flow span::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--tint); flex: none; }
.flow span.done { color: var(--fg); } .flow span.done::before { background: var(--ok); }
.flow span.now { color: var(--fg); font-weight: 600; } .flow span.now::before { background: var(--fg); animation: now 1.6s ease-in-out infinite alternate; }
.flow i { flex: 1; min-width: 8px; height: 1px; background: var(--tint); }
.mono { font-family: var(--mono); font-size: 0.92em; }
.notify { display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--wash); border-radius: 18px; padding: 14px 16px; }
.notify p { margin: 0; font-weight: 600; } .notify small { display: block; color: var(--muted); font-size: 13px; font-weight: 400; }
.pill { flex: none; border: 0; border-radius: 999px; padding: 10px 18px; font: 600 15px var(--text); color: var(--on); background: var(--fg); }
.pill.quiet { color: var(--fg); background: var(--tint); }
.pill[hidden] { display: none; }
h2 { font: 600 17px var(--text); margin: 0 0 12px; }
h3 { font: 600 13px var(--text); color: var(--muted); margin: 20px 0 10px; }
ul.better { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
ul.better li { position: relative; padding-left: 18px; font-size: 16px; }
ul.better li::before { content: ""; position: absolute; left: 2px; top: 0.6em; width: 6px; height: 6px; border-radius: 50%; background: var(--ai); }
details { margin-top: 18px; } summary { color: var(--muted); font: 600 13px/44px var(--text); cursor: pointer; }
.fresh { margin: 0; color: var(--muted); font-size: 12px; text-align: center; }
ul.changes { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
ul.changes li { font-size: 15px; }
ul.changes small { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
ul.older li { color: var(--muted); }
.more { margin-top: 12px; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { .meter span { transition: none; } .meter.wait span { animation: none; width: 100%; opacity: 0.3; } .steps i.now { animation: none; opacity: 0.5; } .flow span.now::before { animation: none; } }
`;

/** The arrow from his iPhone's build to the newest one. */
const ARROW_SVG =
  '<svg class="arrow" viewBox="0 0 18 18" aria-label="then"><path d="M3 9h11m-4-4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
/** The Home Screen copy's name, as iOS lists it under Notifications. */
const UPDATES_NAME = "Life Updates";

const TICK_SVG =
  '<svg class="tick" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="13" fill="currentColor" opacity="0.16"/><path d="M8.5 14.5l3.6 3.6 7.4-8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** The page's script: draws `installViewOf`'s answer (plain text, never HTML), follows an install closely and the
 * rest calmly, and keeps his notifications switch. */
const PAGE_SCRIPT = `
${EMBEDDED_SCRIPT}
const PAGE = "__PAGE__";
const $ = (id) => document.getElementById(id);
const TICK = ${JSON.stringify(TICK_SVG)};
const ARROW = ${JSON.stringify(ARROW_SVG)};
const INSTALL_STEPS = ["Download", "Install", "Open Life"];
let status;
let reached = true;
let tappedAt = 0;
let timer = 0;
let showAll = false;
let checkedAt = 0;
let isChecking = true;
const make = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
function fact(label, value, note) {
  const card = make("div", undefined, "fact");
  card.append(make("span", label), make("b", value), make("small", note));
  return card;
}
function draw() {
  const now = Date.now();
  const view = installViewOf(reached ? status : undefined, tappedAt, now);
  if (!view.isLive && tappedAt && view.action !== undefined) tappedAt = 0;
  const stage = $("stage");
  stage.dataset.tone = view.tone;
  const title = $("title");
  title.textContent = view.title;
  if (view.tone === "ok") title.insertAdjacentHTML("afterbegin", TICK);
  $("detail").textContent = view.detail;
  const button = $("install");
  button.hidden = !view.action;
  if (view.action) {
    button.href = view.action.href;
    button.textContent = view.action.label;
    button.className = view.action.primary ? "button" : "button quiet";
  }
  const meter = $("meter");
  meter.hidden = view.fill === undefined;
  meter.classList.toggle("wait", view.fill === 0);
  meter.firstElementChild.style.width = view.fill ? Math.round(view.fill * 100) + "%" : "";
  const flow = $("flow");
  flow.hidden = view.step === undefined;
  const flowAt = String(view.step);
  if (view.step !== undefined && flow.dataset.at !== flowAt) {
    flow.dataset.at = flowAt;
    const parts = INSTALL_STEPS.flatMap((name, i) => {
      const step = make("span", name, i < view.step ? "done" : i === view.step ? "now" : "");
      return i === 0 ? [step] : [make("i"), step];
    });
    flow.replaceChildren(...parts);
  }
  const facts = $("facts");
  facts.replaceChildren();
  const latest = reached && status ? status.latest : null;
  const phone = reached && status && typeof status.phone === "object" ? status.phone : null;
  // Left to right: what his iPhone runs, then the newest build it can take; one card once they are the same.
  const isSame = phone && latest && phone.build === latest.build;
  if (phone) facts.append(fact(isSame ? "On your iPhone · newest" : "On your iPhone", buildLabelOf(phone.build), "seen " + agoOf(phone.seenAt, now)));
  // The arrow only points to a newer build: a phone ahead of the page sees what the page offers beside it.
  const isAhead = phone && latest && phone.build > latest.build;
  if (phone && latest && !isSame && !isAhead) facts.insertAdjacentHTML("beforeend", ARROW);
  if (latest && !isSame) facts.append(fact(isAhead ? "On this page" : "Newest", buildLabelOf(latest.build), (latest.bytes / 1048576).toFixed(1) + " MB"));
  facts.hidden = !facts.children.length;
  $("notify").hidden = !reached;
  const next = reached && status ? makingViewOf(status, now) : undefined;
  $("next").hidden = !next;
  if (next) {
    $("next").dataset.tone = next.tone;
    $("nextTitle").textContent = next.title;
    $("nextDetail").textContent = next.detail;
    $("steps").hidden = next.tone !== "busy";
    const bars = Array.from({ length: next.of }, (_, i) => i < next.done ? "done" : i === next.done ? "now" : "");
    if ($("steps").dataset.at !== bars.join()) { $("steps").dataset.at = bars.join(); $("steps").replaceChildren(...bars.map((cls) => make("i", undefined, cls))); }
  }
  $("fresh").textContent = isChecking ? "Checking" : reached ? "Checked " + agoOf(new Date(checkedAt).toISOString(), now) : checkedAt ? "Last reached your Mac " + agoOf(new Date(checkedAt).toISOString(), now) : "Not reached yet";
  $("whatsNew").hidden = !latest;
  if (latest) {
    const better = improvementsOf(latest, phone ? phone.build : "");
    $("better").replaceChildren(...better.map((line) => make("li", line)));
    $("better").hidden = !better.length;
    const since = phone && phone.build !== latest.build ? buildInstantOf(phone.build) : 0;
    const all = showAll ? latest.changes : latest.changes.slice(0, 8);
    const item = (c) => { const li = make("li", c.subject); li.append(make("small", agoOf(c.at, now))); return li; };
    const fresh = since ? all.filter((c) => Date.parse(c.at) > since) : all;
    const older = since ? all.filter((c) => Date.parse(c.at) <= since) : [];
    $("newTitle").textContent = since && better.length ? "New since your iPhone's build" : "What's new";
    $("changes").replaceChildren(...fresh.map(item));
    $("changes").hidden = !fresh.length;
    $("olderTitle").hidden = !older.length;
    $("older").replaceChildren(...older.map(item));
    $("older").hidden = !older.length;
    $("more").hidden = showAll || latest.changes.length <= 8;
    $("more").textContent = "Show " + (latest.changes.length - 8) + " more";
  }
  return view.isLive;
}
// A newer page from the Mac replaces this one, once per version and never during an install.
function renew(isLive) {
  const next = status && status.page;
  if (isLive || !reached || !next || next === PAGE || sessionStorage.getItem("page") === next) return;
  sessionStorage.setItem("page", next);
  location.reload();
}
let asked = 0;
async function refresh() {
  clearTimeout(timer);
  asked += 1;
  const mine = asked;
  isChecking = true;
  if (Date.now() - checkedAt > 60000) draw();
  const controller = new AbortController();
  const limit = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch("/status.json", { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(String(res.status));
    const answer = await res.json();
    if (mine !== asked) return;
    status = answer;
    reached = true;
    checkedAt = Date.now();
  } catch { if (mine !== asked) return; reached = false; }
  finally { clearTimeout(limit); }
  isChecking = false;
  const live = draw();
  renew(live);
  const isMaking = reached && status.making && status.making.isRunning;
  timer = setTimeout(refresh, live ? 1500 : isMaking || !reached ? 4000 : 15000);
}
$("install").addEventListener("click", () => { tappedAt = Date.now(); draw(); setTimeout(refresh, 800); });
$("more").addEventListener("click", () => { showAll = true; draw(); });
// iOS freezes a Home Screen copy in the background: every way back asks the Mac again at once.
const isVisible = () => document.visibilityState === "visible";
document.addEventListener("visibilitychange", () => { if (isVisible()) refresh(); });
addEventListener("pageshow", (event) => { if (event.persisted) refresh(); });
addEventListener("online", refresh);

// Notifications: only the Home Screen copy can ask (iOS); the switch subscribes this phone with the Mac's key.
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function subscription() {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function drawNotify() {
  const [title, note, on, test] = ["notifyTitle", "notifyNote", "notifyOn", "notifyTest"].map($);
  on.hidden = true; test.hidden = true;
  if (!canPush || !isStandalone) {
    title.textContent = "Get notified of new builds";
    note.textContent = "Share › Add to Home Screen, then open it from there.";
    return;
  }
  if (Notification.permission === "denied") {
    title.textContent = "Notifications are off";
    note.textContent = "Turn them on in Settings, Notifications, ${UPDATES_NAME}.";
    return;
  }
  const sub = await subscription().catch(() => null);
  if (sub && Notification.permission === "granted") {
    title.textContent = "Notifications on";
    note.textContent = "You hear about each new build.";
    test.hidden = false;
    on.hidden = false; on.textContent = "Turn off"; on.className = "pill quiet";
    return;
  }
  title.textContent = "Get notified of new builds";
  note.textContent = "One notification per new build, with its number.";
  on.hidden = false; on.textContent = "Turn on"; on.className = "pill";
}
async function toggleNotify() {
  const sub = await subscription().catch(() => null);
  if (sub) {
    await fetch("/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    return drawNotify();
  }
  if ((await Notification.requestPermission()) !== "granted") return drawNotify();
  const { publicKey } = await (await fetch("/push/key", { cache: "no-store" })).json();
  const reg = await navigator.serviceWorker.ready;
  const raw = atob(publicKey.replace(/-/g, "+").replace(/_/g, "/"));
  const key = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  const next = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await fetch("/push/subscribe", { method: "POST", body: JSON.stringify(next) });
  drawNotify();
}
async function testNotify() {
  const sub = await subscription().catch(() => null);
  if (sub) await fetch("/push/test", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
}
$("notifyOn").addEventListener("click", () => { toggleNotify().catch(drawNotify); });
$("notifyTest").addEventListener("click", () => { testNotify(); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").then(drawNotify, drawNotify); else drawNotify();
refresh();
`;

const PAGE_VERSION_MARK = "__PAGE__";
const HASH_RADIX = 36;
/** Names one exact page, so an open copy knows when the Mac serves another. */
const pageVersionOf = (html: string): string =>
  Bun.hash(html).toString(HASH_RADIX);

/** The version a page carries (`status.json` names the served one). */
const versionInPage = (html: string): string =>
  PAGE_VERSION.exec(html)?.groups?.version ?? "";

/** The page shell; everything in it comes from `status.json` and the script above. */
const otaLandingHtml = (opts: { title: string }): string => {
  const title = Bun.escapeHTML(opts.title);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="${title} Updates">
  <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
  <meta name="theme-color" content="#f3f4f5" media="(prefers-color-scheme: light)">
  <link rel="manifest" href="/app.webmanifest">
  <link rel="apple-touch-icon" href="/assets/icon-180.png">
  <link rel="icon" href="/assets/icon-180.png">
  <title>${title} Updates</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <main>
    <header>
      <img src="/assets/icon-180.png" alt="">
      <div><h1>${title} Updates</h1><p>Dev channel · every change merged to main</p></div>
    </header>
    <section class="stage" id="stage" data-tone="quiet" aria-live="polite">
      <p class="title" id="title">Checking</p>
      <p class="detail" id="detail">Looking at your Mac and your iPhone.</p>
      <div class="meter" id="meter" hidden><span></span></div>
      <div class="flow" id="flow" hidden></div>
      <a class="button" id="install" hidden>Install</a>
    </section>
    <section class="next" id="next" aria-live="polite" hidden>
      <p><span id="nextTitle"></span><small id="nextDetail"></small></p>
      <div class="steps" id="steps"></div>
    </section>
    <section class="facts" id="facts" hidden></section>
    <section id="whatsNew" hidden>
      <h2 id="newTitle">What's new</h2>
      <ul class="better" id="better"></ul>
      <details>
        <summary>Every change, as merged</summary>
        <ul class="changes" id="changes"></ul>
        <h3 id="olderTitle" hidden>Already on your iPhone</h3>
        <ul class="changes older" id="older" hidden></ul>
        <button class="pill quiet more" id="more" hidden></button>
      </details>
    </section>
    <section class="notify" id="notify">
      <p><span id="notifyTitle">Get notified of new builds</span><small id="notifyNote"></small></p>
      <div><button class="pill quiet" id="notifyTest" hidden>Test</button> <button class="pill" id="notifyOn" hidden>Turn on</button></div>
    </section>
    <p class="fresh" id="fresh">Checking</p>
  </main>
  <script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
  return html.replace(PAGE_VERSION_MARK, pageVersionOf(html));
};

/** The Home Screen copy's manifest: its own name, Life's icon, black. */
const webManifestOf = (title: string): string =>
  JSON.stringify(
    Object.fromEntries([
      ["background_color", "#000000"],
      ["display", "standalone"],
      [
        "icons",
        [
          { sizes: "180x180", src: "/assets/icon-180.png", type: "image/png" },
          { sizes: "512x512", src: "/assets/icon-512.png", type: "image/png" },
        ],
      ],
      ["name", `${title} Updates`],
      ["short_name", `${title} Updates`],
      ["start_url", "/"],
      ["theme_color", "#000000"],
    ])
  );

/** The service worker: shows a push as it came (title, body) and opens the page on a tap. */
const SERVICE_WORKER = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil(self.registration.showNotification(data.title || "Life", {
    body: data.body || "", icon: "/assets/icon-180.png", badge: "/assets/icon-180.png", tag: data.tag || "build", data: { url: "/" },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { c.navigate("/"); return c.focus(); } }
    return self.clients.openWindow("/");
  })());
});
`;

export { otaLandingHtml, SERVICE_WORKER, versionInPage, webManifestOf };
