// Pure HTML renderers and phone validation for the Windows setup page (`setup.js`).

export const E164 = /^\+\d{6,15}$/;
export const cleanPhone = (raw) =>
  String(raw ?? "")
    .trim()
    .replace(/[\s().-]+/g, "");
export const invalidPhone = (raw) =>
  Boolean(raw?.trim()) && !E164.test(cleanPhone(raw));

/** Runs a setup flow's lines in order; sets `flow.done = true` once every line passes so Continue / key fields unlock. */
export async function runFlowSteps(flow, { before, draw, onStartLine }) {
  if (!flow || flow.running) {
    return false;
  }
  flow.running = true;
  flow.done = false;
  flow.why = "";
  draw();
  if (before) {
    const why = await before();
    if (why) {
      flow.why = why;
      flow.running = false;
      draw();
      return false;
    }
  }
  while (flow.at < flow.lines.length) {
    const line = flow.lines[flow.at];
    onStartLine?.();
    const ok = await line.run();
    if (!ok) {
      flow.why = line.why;
      flow.running = false;
      draw();
      return false;
    }
    flow.at += 1;
    draw();
  }
  flow.done = true;
  flow.running = false;
  draw();
  return true;
}

/** What connecting would do on Step 5, none while a ticked row connects, and what is left once nothing more can be done here. */
export function sourcesAnswerOf(list, picked) {
  const on = list.filter((x) => picked[x.id] && x.state === "off");
  const ticked = list.filter((x) => picked[x.id] || x.state !== "off");
  if (ticked.length === 0) {
    return "Skip for now";
  }
  if (
    ticked.some(
      (x) => x.state === "connecting" || x.state === "waiting_on_user"
    )
  ) {
    return null;
  }
  if (on.length > 0) {
    return `Connect ${on.length}`;
  }
  const broken = ticked.filter((x) => x.state === "broken").length;
  return broken > 0 ? `Continue, fix ${broken} later` : "Continue";
}

const farAnswerOf = ({ FAR, aiIntegration, hasEnabledSources, picked }) => {
  if (!hasEnabledSources()) {
    return "Continue";
  }
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  const at = choices.findIndex((c) => c.from === picked()?.from);
  return at >= 0 ? FAR[at] : null;
};

/** The one cream answer at the foot for `id`, or null while the step has nothing to answer. */
export function stepAnswerOf(id, ctx) {
  const { S, sources } = ctx;
  if (id === "pair" && S.app?.started === false) {
    return "Set up Life…";
  }
  switch (id) {
    case "ai":
      return S.flows.ai?.done === true ? "Continue" : null;
    case "backup":
      if (S.backupKey) {
        return "I saved it";
      }
      return S.folders.length === 0 ? "Skip for now" : "Back up here";
    case "computer":
      return "Start";
    case "far":
      return farAnswerOf(ctx);
    case "langs":
      return S.voiceKeySet ? "Continue" : null;
    case "sources":
      return sourcesAnswerOf(sources(), S.picked);
    case "you":
      return S.name.trim() && !invalidPhone(S.phone) ? "That’s me" : null;
    default:
      return null;
  }
}

export const esc = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The mark: Life's L, in the page's cream (`setup-server.ts` serves it in `currentColor`). */
export const mark = () => '<div class="mark"></div>';

/** A step's failure, in the helper's own words. */
export const whyLine = (why) =>
  why ? `<div class="why">${esc(why)}</div>` : "";

/** A source's state as the row shows it. */
export function srcState(x) {
  const dots = { broken: "!", connecting: "spin", working: "✓" };
  const dot = dots[x.state];
  if (dot === "✓") {
    return '<span class="ok">✓</span>';
  }
  if (dot === "!") {
    return '<span class="flag">!</span>';
  }
  if (dot === "spin") {
    return '<span class="spin"></span>';
  }
  return x.state === "waiting_on_user" ? '<span class="ai">Waiting</span>' : "";
}

/** A step's lines that tick themselves: what it runs, the one running, and, when one failed, its why and fix. */
export function flowLines(S, id) {
  const flow = S.flows[id];
  if (!flow) {
    return "";
  }
  const lines = flow.lines.map((line, i) => {
    const now = i === flow.at && !flow.done;
    const cls =
      i < flow.at || flow.done ? "done" : now ? (flow.why ? "bad" : "now") : "";
    const right =
      now && !flow.why
        ? `<small><span class="spin"></span>${esc(line.wait)}</small>`
        : "";
    const why =
      now && flow.why
        ? `<span class="why">${esc(flow.why)}${line.fix ? `<button type="button" class="chip sm" data-retry="${id}">${esc(line.fix)}</button>` : ""}</span>`
        : "";
    return `<li class="${cls}">${esc(line.t)}${right}${why}</li>`;
  });
  const opened = S.openedUrl
    ? `<div class="opened">Opened in your browser. <a href="${esc(S.openedUrl)}" target="_blank" rel="noreferrer">Open it again</a></div>`
    : "";
  return `<ol class="steps">${lines.join("")}</ol>${opened}`;
}

/** An option card: a radio, its name, one line of facts and what it costs. */
export function optionCard(o) {
  const fig = o.fig
    ? `<span class="fig">${esc(o.fig)}${o.figSmall ? `<small>${esc(o.figSmall)}</small>` : ""}</span>`
    : "";
  const pick = o.pick ? "<em>Life's pick</em>" : "";
  return `<button type="button" class="opt" role="radio" ${o.data} aria-checked="${o.chosen}"><i></i><span><b>${esc(o.title)}${pick}</b><small>${esc(o.text)}</small></span>${fig}</button>`;
}

/** Builds each setup step's HTML renderer from shared state `S` and host helpers. */
export function createStepsUI(ctx) {
  const {
    AI_PICKS,
    LANGS,
    S,
    aiIntegration,
    hasEnabledSources,
    integrationWithId,
    phoneOriginProblem,
    picked,
    provider,
    sources,
  } = ctx;
  return {
    ai() {
      const running = S.flows.ai?.running === true;
      const cards = AI_PICKS.map((pick) =>
        optionCard({
          chosen: String(S.ai === pick.id),
          data: `data-ai="${pick.id}"`,
          fig: pick.fig,
          figSmall: pick.figSmall,
          text: pick.line,
          title: pick.name,
        })
      ).join("");
      const flow = S.flows.ai
        ? `<div class="tile">${flowLines(S, "ai")}</div>`
        : "";
      const privacy =
        S.ai === "openrouter" || S.ai === "both"
          ? `<div class="priv">OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time.</div>`
          : "";
      return `${mark()}<h2 class="q">Which AI should Life think with?</h2><p class="lead">Life sends it your words to understand them, on your own account. You can switch later by asking Life.</p><div class="opts"${running ? ' style="opacity:.5"' : ""}>${cards}</div>${flow}${privacy}`;
    },
    backup() {
      if (S.backupKey) {
        return `${mark()}<h2 class="q">Keep this key somewhere safe</h2><p class="lead">It opens your backup if this PC is lost. It is shown only now.</p><div class="key">${esc(S.backupKey)}</div><div class="chips"><button type="button" class="chip" data-copy>Copy</button></div><div class="priv">Without this key nobody can read the copy: not ${esc(provider())}, not Life's developer.</div>`;
      }
      if (S.folders.length === 0) {
        return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Every night, encrypted, so a lost PC loses nothing.</p><div class="say">No OneDrive or Google Drive on this PC yet.</div>${whyLine(S.saveWhy)}`;
      }
      const cards = S.folders
        .map((folder) =>
          optionCard({
            chosen: String(S.folder?.path === folder.path),
            data: `data-bk="${esc(folder.path)}"`,
            fig: "",
            text: "Found on this PC",
            title: folder.name,
          })
        )
        .join("");
      return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Every night, encrypted, so a lost PC loses nothing.</p><div class="opts">${cards}</div><div class="tile"><div class="say">Life keeps its folder downloaded on this PC, so the copy never leaves it first.</div></div><div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div><div class="priv">Only a locked copy goes there. Its key stays with you.</div>${whyLine(S.saveWhy)}`;
    },
    computer() {
      const pc = S.computer;
      return `${mark()}<h2 class="q">Welcome to Life</h2><p class="lead">Life keeps your memory on this PC. Nothing of yours goes anywhere you don’t choose.</p><div class="tile"><div class="kv"><span>This PC</span><b>${esc(pc?.line ?? "Reading this PC…")}</b></div>${pc ? `<div class="say">${pc.capable ? "It can hear your voice itself." : "Your voice will be heard by ElevenLabs: this PC can’t do it itself yet."}</div>` : ""}</div>`;
    },
    far() {
      if (!hasEnabledSources()) {
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">No sources connected yet. Life starts from today, and you can add sources any time.</p>`;
      }
      const far = aiIntegration()?.howFarBack;
      if (!far) {
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first. You can use it from tonight.</p><div class="num"><span class="spin"></span>Reading what your sources hold…</div>`;
      }
      const held = S.ints.filter(
        (x) => x.group === "sources" && x.state !== "off" && x.holds
      );
      const holding = held.length
        ? `<div class="tile">${held.map((x) => `<div class="kv"><span>${esc(x.name)}</span><b>${esc(x.holds)}</b></div>`).join("")}</div>`
        : "";
      const cards = far.choices
        .map((choice) =>
          optionCard({
            chosen: String(picked()?.from === choice.from),
            data: `data-far="${esc(choice.from)}"`,
            fig:
              choice.usd === undefined
                ? "On your Claude plan"
                : `about $${Math.round(choice.usd)}`,
            pick: Boolean(choice.pick),
            text:
              choice.hours < 8
                ? "ready tonight"
                : `about ${Math.round(choice.hours)} hours`,
            title: choice.label,
          })
        )
        .join("");
      return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first. You can use it from tonight.</p>${holding}<div class="opts">${cards}</div><div class="priv">Read by ${esc(aiIntegration()?.name ?? "the AI you chose")}, on your own account. Your pick is your OK: Life never asks again for this.</div>${whyLine(S.saveWhy)}`;
    },
    langs() {
      const pills = LANGS.map(
        (l) =>
          `<button type="button" class="val" data-lang="${l}" aria-pressed="${Boolean(S.langs[l])}">${l}</button>`
      ).join("");
      const key = S.voiceKeySet
        ? flowLines(S, "voiceDone")
        : S.flows.voice
          ? `${flowLines(S, "voice")}${S.flows.voice.done ? `<div class="field"><label for="eleven">Paste your key here</label><input id="eleven" type="password" value="${esc(S.elevenKey)}" autocomplete="off"></div><div class="chips"><button type="button" class="chip" data-save>Save</button><button type="button" class="chip" data-skip>Skip for now</button></div>${whyLine(S.elevenWhy)}` : ""}`
          : `<div class="chips"><button type="button" class="chip" data-eleven>Set up ElevenLabs</button><button type="button" class="chip" data-skip>Skip for now</button></div>`;
      return `${mark()}<h2 class="q">Which languages are spoken around you?</h2><p class="lead">So Life hears your day right. Tick every one, even the occasional.</p><div class="vals">${pills}</div><div class="tile"><div class="say">ElevenLabs hears your voice for this PC.</div><div class="kv"><span>Paid to ElevenLabs</span><b>$0.20 an hour heard</b></div>${key}<div class="priv">Only your recordings go to ElevenLabs, on your account. A few hours a month are free.</div></div>${whyLine(S.saveWhy)}`;
    },
    pair() {
      if (S.app?.started !== true) {
        return `${mark()}<h2 class="q">Pair an app</h2>`;
      }
      const { paired, pairedAtEntry } = S;
      if (paired) {
        return `${mark()}<h2 class="q">Your phone is in</h2><p class="lead">Life goes on from there. This tab can be closed.</p><div class="two-up"><div class="num"><i>1</i>Open the invite we emailed to ${esc(S.email || "your address")}</div><div><div class="say ok">✓ Paired with your phone</div></div></div>`;
      }
      const originWhy = phoneOriginProblem();
      const badge = pairedAtEntry ? "" : "<i>2</i>";
      const heading = pairedAtEntry
        ? ""
        : `<div class="num">${badge}Then open Life and scan this</div>`;
      const waiting = pairedAtEntry
        ? ""
        : '<div class="num"><span class="spin"></span>Waiting for your phone…</div>';
      const codeLine = S.code
        ? `<div class="code">Pairing code: <b>${esc(S.code)}</b></div>`
        : "";
      const qrBlock = S.link
        ? `<div class="qr" id="qr"></div>${codeLine}`
        : `<button type="button" class="chip" data-code>Show the code</button>${whyLine(S.saveWhy)}`;
      const scan = originWhy
        ? `<div class="num">${badge}Set a reachable HTTPS address first</div><div class="why">${esc(originWhy)}</div><div class="field"><label for="origin">HTTPS address (tunnel)</label><input id="origin" placeholder="https://life.example.com" value="${esc(S.origin)}" autocomplete="off"></div><div class="chips"><button type="button" class="chip" data-save-origin>Save address</button></div>${whyLine(S.originWhy)}`
        : `${heading}${qrBlock}${waiting}`;
      if (pairedAtEntry) {
        return `${mark()}<h2 class="q">Pair an app</h2><p class="lead">Scan with Life on your iPhone, or type the pairing code in any app you connect.</p><div class="qrw">${scan}</div>`;
      }
      return `${mark()}<h2 class="q">Now your iPhone</h2><p class="lead">Everything else happens on your phone, with Life.</p><div class="two-up"><div class="num"><i>1</i>Open the invite we emailed to ${esc(S.email || "your address")}</div><div><div class="qrw">${scan}</div></div></div>`;
    },
    sources() {
      const list = sources();
      const rows = list
        .map((x) => {
          const ticked = Boolean(S.picked[x.id]) || x.state !== "off";
          const value = x.value
            ? `<span class="vl"><q>${esc(x.value.ask)}</q> <span>${esc(x.value.answer)}</span></span>`
            : "";
          const why = S.rowWhy?.[x.id]
            ? `<span class="why">${esc(S.rowWhy[x.id])}</span>`
            : `<span class="priv">${esc(x.privacy)}</span>`;
          const state = ticked ? srcState(x) : "";
          return `<button type="button" class="irow" role="checkbox" data-src="${esc(x.id)}" aria-checked="${ticked}"><span class="tk"></span><span class="tx"><b>${esc(x.name)}</b>${value}${why}</span><span class="st">${state}</span></button>`;
        })
        .join("");
      const googleConnected = integrationWithId("google")?.state === "working";
      const anotherGoogle = googleConnected
        ? `<div class="tile"><div class="field"><label for="extra-google">Add another Google account</label><input id="extra-google" placeholder="work@example.com" value="${esc(S.extraGoogle)}" autocomplete="off"></div><div class="chips"><button type="button" class="chip" data-add-google>Connect account</button></div>${whyLine(S.rowWhy.google)}</div>`
        : "";
      return `${mark()}<h2 class="q">What should Life read?</h2><p class="lead">The more it reads, the more it can answer. Tick what you want; add the rest any time.</p><div class="rows">${rows}</div>${anotherGoogle}`;
    },
    you() {
      const phoneHint = invalidPhone(S.phone)
        ? `<div class="why">Use international format, like +33612345678, or leave blank.</div>`
        : "";
      return `${mark()}<h2 class="q">Is this you?</h2><p class="lead">Read from this PC. Life calls you by your first name.</p><div class="field"><label for="name">Name</label><input id="name" value="${esc(S.name)}" autocomplete="off"></div><div class="field"><label for="email">Email</label><input id="email" value="${esc(S.email)}" autocomplete="off"></div><div class="field"><label for="phone">Phone (optional)</label><input id="phone" placeholder="+33612345678" value="${esc(S.phone)}" autocomplete="off"></div>${phoneHint}<div class="priv">Life uses your name and phone to know which messages are yours. The email is where your phone’s invite goes.</div>`;
    },
  };
}
