// Done, sources, and identity step HTML renderers for the Windows setup page (`setup-steps.js`).

import { aiReadinessOf, esc, mark, whyLine } from "./setup-agents.js";
import { invalidPhone } from "./setup-state.js";
import { srcState } from "./setup-steps-helpers.js";

/** Renders the closing ("done") step HTML. */
export function doneStepHtml({ S, aiIntegration, hasEnabledSources }) {
  const state =
    /** @type {{
     *   app?: {
     *     aiOverview?: {
     *       askLife?: { setup?: string },
     *       memory?: { isPausedReserve?: boolean }
     *     } | null,
     *     backupKeyUnsaved?: boolean,
     *     moveUnfinished?: boolean,
     *     phonePaired?: boolean,
     *     transcriptionStatus?: string
     *   } | null,
     *   backupWhy?: string,
     *   hasBackup?: boolean,
     *   ints?: { state?: string }[],
     *   settings?: { aiDeferred?: boolean, sources?: string[], voice?: { transcriber?: string } } | null,
     *   web?: { address?: string | null, canChange?: boolean, expires?: string | null, pendingName?: string | null } | null,
     *   webState?: string
     * }} */ (/** @type {unknown} */ (S));
  const readAiIntegration =
    /** @type {(() => { isUnread?: boolean, openStep?: string, problem?: string, state?: string } | undefined) | undefined} */ (
      /** @type {unknown} */ (aiIntegration)
    );
  const readHasEnabledSources = /** @type {() => boolean} */ (
    /** @type {unknown} */ (hasEnabledSources)
  );
  const isPaired = state.app?.phonePaired === true;
  const aiInt = readAiIntegration?.();
  const deferred = state.settings?.aiDeferred === true;
  const readiness = deferred ? null : aiReadinessOf(S, aiInt, true);
  const voice = (state.settings?.sources ?? []).includes("voice");
  const transcriber = state.settings?.voice?.transcriber;
  const voiceWhere =
    transcriber === "local"
      ? "Voice notes are transcribed here on this PC."
      : transcriber === "mai"
        ? "Voice notes are transcribed in the cloud, as you chose."
        : transcriber === "hybrid"
          ? "Voice notes are transcribed here on this PC, and other languages in the cloud, as you chose."
          : "Voice notes are transcribed as you chose in setup.";
  const webReadyAddress =
    typeof state.web?.address === "string" &&
    state.web.address !== "" &&
    typeof state.web.expires === "string" &&
    state.web.expires !== ""
      ? state.web.address
      : null;
  const webPending =
    (typeof state.web?.pendingName === "string" &&
      state.web.pendingName !== "") ||
    (typeof state.web?.address === "string" &&
      state.web.address !== "" &&
      webReadyAddress === null);
  let webRow;
  if (webReadyAddress !== null) {
    webRow = `<div class="kv"><span>Web address</span><span class="web-val"><b class="addr-inline">${esc(webReadyAddress)}</b><button type="button" class="chip sm" data-copy-text="${esc(webReadyAddress)}">Copy</button></span></div>`;
  } else if (webPending) {
    webRow =
      '<div class="kv"><span>Web address</span><span class="web-val">Setting up…</span></div>';
  } else if (state.webState === "failed") {
    webRow =
      '<div class="kv"><span>Web address</span><span class="web-val"><span class="flag">Couldn’t check</span><button type="button" class="chip sm" data-retry-web>Retry</button></span></div>';
  } else if (state.webState === "loaded") {
    webRow =
      '<div class="kv"><span>Web address</span><span class="web-val"><span>Not set up</span><button type="button" class="chip sm" data-web="open">Set up</button></span></div>';
  } else {
    webRow =
      '<div class="kv"><span>Web address</span><span class="web-val">Checking…</span></div>';
  }
  const memoryStatus =
    readiness?.memory.kind === "ready"
      ? `<span class="ok">${esc(readiness.memory.label)}</span>`
      : esc(
          readiness?.memory.detail ??
            readiness?.memory.label ??
            (deferred ? "Not set up" : "Checking…")
        );
  const agentStatus =
    readiness?.agents.kind === "ready"
      ? `<span class="ok">${esc(readiness.agents.label)}</span>`
      : esc(
          readiness?.agents.detail ??
            readiness?.agents.label ??
            (deferred ? "Not set up" : "Checking…")
        );
  const askLifePaused = state.app?.aiOverview?.askLife?.setup === "paused";
  const memoryQuotaPaused =
    state.app?.aiOverview?.memory?.isPausedReserve === true;
  const memoryNeedsSetup =
    readiness?.memory.kind === "not_ready" &&
    aiInt?.isUnread !== true &&
    (aiInt?.openStep === "ai" || aiInt?.state === "waiting_on_user");
  const agentUnready =
    !askLifePaused &&
    (readiness?.agents.kind === "memory_only" ||
      readiness?.agents.kind === "not_ready");
  const transcriptionNeeded =
    state.app?.transcriptionStatus !== undefined
      ? state.app.transcriptionStatus !== "done"
      : !voice;
  /** @type {{ actionLabel: string, detail: string, step: string, title: string } | null} */
  let nextAction = null;
  if (isPaired) {
    if (deferred) {
      nextAction = {
        actionLabel: "Choose AI",
        detail:
          "Choose an AI account so Life can build your memory and answer from your phone.",
        step: "ai",
        title: "Choose an AI account",
      };
    } else if (memoryNeedsSetup) {
      nextAction = {
        actionLabel: "Open AI setup",
        detail:
          readiness?.memory.detail ??
          "Finish setting up your AI account so Life can build your memory.",
        step: "ai",
        title: "Finish Memory AI setup",
      };
    } else if (agentUnready) {
      nextAction = {
        actionLabel: "Open AI accounts",
        detail:
          "Connect an agent account so Ask Life can answer from your phone.",
        step: "agents",
        title: "Set up Ask Life",
      };
    } else if (!readHasEnabledSources()) {
      nextAction = {
        actionLabel: "Connect sources",
        detail: "Choose which mail and accounts Life should read on this PC.",
        step: "sources",
        title: "Connect your sources",
      };
    } else if (state.hasBackup !== true) {
      nextAction = {
        actionLabel: "Set up backup",
        detail: "Keep an encrypted nightly copy in OneDrive or Google Drive.",
        step: "backup",
        title: "Turn on encrypted backup",
      };
    } else if (
      state.web?.canChange === true &&
      (state.web.pendingName ?? "") === ""
    ) {
      nextAction = {
        actionLabel: "Web address",
        detail: "Keep your random address, or rename it once.",
        step: "address",
        title: "Choose a custom web address",
      };
    }
  }
  const needsAttention =
    deferred ||
    (readiness !== null && readiness.memory.kind !== "ready") ||
    (!askLifePaused && readiness?.agents.kind === "not_ready") ||
    (Array.isArray(state.ints) &&
      state.ints.some((i) => i.state === "broken")) ||
    (typeof state.backupWhy === "string" && state.backupWhy !== "");
  const heading = !isPaired
    ? "Life is running"
    : needsAttention
      ? "Connected — a few things still need you"
      : "You’re connected";
  const lead = !isPaired
    ? "You can pair your phone anytime."
    : needsAttention
      ? "Life is running on this PC, but a few things still need your attention."
      : "Life is running on this PC. Go on with your phone.";
  const voiceNote =
    voice && !transcriptionNeeded ? `<div class="say">${voiceWhere}</div>` : "";
  const readyTile =
    isPaired || readiness !== null
      ? `<div class="tile"><h3 class="grp">What’s ready</h3><div class="kv"><span>Memory</span><b>${memoryStatus}</b></div><div class="kv"><span>Ask Life &amp; agents</span><b>${agentStatus}</b></div>${isPaired ? webRow : ""}${voiceNote}</div>`
      : "";
  /** @type {{ actionAttr: string, actionLabel: string, detail: string }} */
  let unpairedAiAction;
  if (deferred) {
    unpairedAiAction = {
      actionAttr: 'data-open-step="ai"',
      actionLabel: "Set up",
      detail: "Memory and Ask Life need an account.",
    };
  } else if (readiness === null) {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: "Set up",
      detail: "Memory and Ask Life need an account.",
    };
  } else if (memoryNeedsSetup) {
    unpairedAiAction = {
      actionAttr: 'data-open-step="ai"',
      actionLabel: "Set up",
      detail:
        readiness.memory.detail ??
        "Finish setting up your AI account so Life can build your memory.",
    };
  } else if (agentUnready) {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: "Set up",
      detail:
        readiness.agents.detail ??
        "Connect an agent account so Ask Life can answer from your phone.",
    };
  } else if (readiness.memory.kind === "not_ready") {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: memoryQuotaPaused ? "Manage" : "Check",
      detail:
        readiness.memory.detail ??
        (memoryQuotaPaused
          ? "Memory quota is paused."
          : "Check your AI account status."),
    };
  } else if (
    readiness.memory.kind === "checking" ||
    readiness.agents.kind === "checking"
  ) {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: "Check",
      detail:
        readiness.memory.kind === "checking"
          ? readiness.memory.label
          : readiness.agents.label,
    };
  } else if (askLifePaused) {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: "Manage",
      detail: "Memory is ready. Ask Life is paused.",
    };
  } else {
    unpairedAiAction = {
      actionAttr: "data-accounts",
      actionLabel: "Manage",
      detail: "Connected and ready.",
    };
  }
  const backupSummary =
    state.app?.backupKeyUnsaved === true
      ? "Recovery key needs saving."
      : state.hasBackup === true
        ? "Encrypted backup is verified."
        : "No backup yet.";
  const deferredActions = isPaired
    ? ""
    : `<div class="tile done-actions"><div class="move-row"><span data-glyph="agents"></span><div><b>AI account</b><small>${esc(unpairedAiAction.detail)}</small></div><button type="button" class="chip sm" ${unpairedAiAction.actionAttr}>${unpairedAiAction.actionLabel}</button></div><div class="move-row"><span data-glyph="memory"></span><div><b>Connect apps</b><small>${readHasEnabledSources() ? "Sources connected." : "Choose what Life can read."}</small></div><button type="button" class="chip sm" data-open-step="sources">Choose</button></div><div class="move-row"><span data-glyph="drive"></span><div><b>Backup</b><small>${backupSummary}</small></div><button type="button" class="chip sm" data-open-step="backup">${state.hasBackup === true && state.app?.backupKeyUnsaved !== true ? "Manage" : "Set up"}</button></div><div class="move-row"><span data-glyph="iphone"></span><div><b>Phone</b><small>Pair when you’re ready.</small></div><button type="button" class="chip sm" data-open-step="pair">Pair</button></div></div>`;
  const nextTile =
    nextAction !== null
      ? `<div class="tile"><div class="kv"><b>${esc(nextAction.title)}</b><button type="button" class="chip sm" data-open-step="${esc(nextAction.step)}">${esc(nextAction.actionLabel)}</button></div><div class="say">${esc(nextAction.detail)}</div></div>`
      : "";
  const finishMoveAction =
    state.app?.moveUnfinished === true
      ? '<button type="button" class="chip" data-move-list>Finish setup</button>'
      : "";
  const featuredStep = nextAction?.step;
  const sourcesChip =
    !isPaired || featuredStep === "sources"
      ? ""
      : '<button type="button" class="chip sm quiet" data-open-step="sources">Sources</button>';
  const langsChip =
    featuredStep === "langs"
      ? ""
      : '<button type="button" class="chip sm quiet" data-open-step="langs">Voice &amp; languages</button>';
  const backupChip =
    !isPaired || featuredStep === "backup"
      ? ""
      : '<button type="button" class="chip sm quiet" data-open-step="backup">Backup</button>';
  const accountsChip =
    !isPaired || featuredStep === "agents"
      ? ""
      : '<button type="button" class="chip sm quiet" data-accounts>AI accounts</button>';
  const addressChip =
    featuredStep === "address"
      ? ""
      : '<button type="button" class="chip sm quiet" data-web="open">Web address</button>';
  const moreSettings = `<details class="more-opts"><summary>More settings</summary><div class="chips chips-start">${sourcesChip}${langsChip}${backupChip}${accountsChip}${addressChip}<button type="button" class="chip sm quiet" data-open-step="computer_screen">Screen and remote control</button><button type="button" class="chip sm quiet" data-open-step="move">Move to another computer</button><button type="button" class="chip sm quiet" data-review>Review setup</button></div></details>`;
  return `${mark()}<h2 class="q">${heading}</h2><p class="lead">${lead}</p>${readyTile}${deferredActions}${nextTile}<div class="chips chips-start">${isPaired ? '<a class="chip" href="/overview">Show Life</a>' : '<button type="button" class="chip quiet" data-close-page>Close for now</button>'}${finishMoveAction}</div><details class="more-opts"><summary>Where Life lives</summary><div class="say">Look for the <b>L</b> icon in the taskbar, by the clock (it may be under the ^ arrow). Right-click it for <b>Open Life</b>, <b>AI accounts…</b>, <b>Set up Life…</b>, <b>Pair an app…</b>, <b>Teach Life your voice…</b>, <b>Save diagnostics</b> and <b>Quit Life</b>.</div></details>${moreSettings}<div class="say closed" hidden id="closed">Your browser kept this tab open. You can close it now.</div>`;
}

/** Renders the sources step HTML.
 * @param {{
 *   S: unknown,
 *   integrationWithId: (id: string) => { state?: string } | undefined,
 *   sourceIconUrlOf: (id: string) => string,
 *   sources: () => unknown[]
 * }} ctx */
export function sourcesStepHtml({
  S,
  integrationWithId,
  sourceIconUrlOf,
  sources,
}) {
  const sourceRows =
    /** @type {{ id: string, name?: string, privacy?: string, state: string, value?: { answer?: string, ask?: string } | null, why?: string }[]} */ (
      /** @type {unknown} */ (sources())
    );
  const {
    busy,
    email,
    extraGoogle,
    picked: pickedSources,
    rowWhy,
    saveWhy,
  } = /** @type {{ busy?: unknown, email?: string, extraGoogle?: string, picked: Record<string, boolean | undefined>, rowWhy?: Record<string, string | null | undefined>, saveWhy?: string }} */ (
    /** @type {unknown} */ (S)
  );
  const google = integrationWithId("google")?.state;
  // "connecting": signed in, and Google couldn't be checked just now.
  const googleConnected = google === "working" || google === "connecting";
  const retryGoogle = google === "broken" || google === "waiting_on_user";
  const googleDisclosure =
    '<div class="priv">Life reads Gmail and requests permission to send mail, plus Google Calendar, Tasks and Contacts. It uses Google Calendar and Tasks if you haven’t chosen others. You approve each send. Connecting sends nothing. Sign-in stays on this PC. What Life reads goes to your chosen AI. If you use Google Workspace, your admin may need to allow Life.</div>';
  const retryGoogleEmail =
    (extraGoogle ?? "").trim() !== "" ? extraGoogle : email;
  const googleControls = googleConnected
    ? `<details class="more-opts"><summary>Add another Google account</summary><div class="tile"><div class="field"><label for="extra-google">Google email</label><input id="extra-google" placeholder="work@example.com" value="${esc(extraGoogle)}" autocomplete="off"></div>${googleDisclosure}<div class="chips chips-start"><button type="button" class="chip" data-add-google>Connect account</button></div></div></details>`
    : retryGoogle
      ? `<div class="tile"><div class="say">Sign-in didn’t finish. Try again with this account or choose another.</div><div class="field"><label for="extra-google">Google email</label><input id="extra-google" placeholder="work@example.com" value="${esc(retryGoogleEmail)}" autocomplete="off"></div>${googleDisclosure}<div class="chips chips-start"><button type="button" class="chip" data-add-google>Try again</button></div></div>`
      : pickedSources.google === true
        ? `<div class="tile"><div class="field"><label for="email">Google email</label><input id="email" type="email" value="${esc(email)}" autocomplete="email"></div>${googleDisclosure}</div>`
        : "";
  const rows = sourceRows
    .map((x) => {
      const ticked = pickedSources[x.id] === true || x.state !== "off";
      const value =
        x.value !== undefined && x.value !== null
          ? `<span class="vl"><q>${esc(x.value.ask)}</q> <span>${esc(x.value.answer)}</span></span>`
          : "";
      const rowError =
        rowWhy?.[x.id] ??
        (x.state === "broken" || x.state === "waiting_on_user"
          ? (x.why ??
            (x.id === "google" && x.state === "waiting_on_user"
              ? "Sign-in didn’t finish. Try again with this account or choose another."
              : undefined))
          : undefined);
      const why =
        typeof rowError === "string" && rowError !== ""
          ? `<span class="why">${esc(rowError)}</span>`
          : `<span class="priv">${esc(x.privacy)}</span>`;
      const state = ticked ? srcState(x) : "";
      const iconUrl = sourceIconUrlOf(x.id);
      const icon =
        iconUrl !== ""
          ? `<img class="net-mark" src="${iconUrl}" alt="" aria-hidden="true">`
          : "";
      const rowHtml = `<button type="button" class="irow" role="checkbox" data-src="${esc(x.id)}" aria-checked="${ticked}"><span class="tk"></span>${icon}<span class="tx"><b>${esc(x.name)}</b>${value}${why}</span><span class="st">${state}</span></button>`;
      return x.id === "google" ? `${rowHtml}${googleControls}` : rowHtml;
    })
    .join("");
  const skip = `<div class="chips"><button type="button" class="chip quiet" data-skip-sources${busy !== null && busy !== undefined ? " disabled" : ""}>Set up later</button></div>`;
  return `${mark()}<h2 class="q">What should Life read?</h2><p class="lead">The more it reads, the more it can answer. Tick what you want; add the rest any time.</p><div class="rows">${rows}</div>${whyLine(saveWhy)}${skip}`;
}

/** Renders the identity ("Is this you?") step HTML. */
export function identityStepHtml(S) {
  const { computer, email, name, phone, youReviewNotice } =
    /** @type {{ computer?: { suggestedName?: string } | false | null, email?: string, name?: string, phone?: string, youReviewNotice?: string }} */ (
      /** @type {unknown} */ (S)
    );
  const suggestedName =
    typeof computer === "object" && computer !== null
      ? computer.suggestedName
      : undefined;
  const hasSuggested =
    typeof suggestedName === "string" && suggestedName.trim() !== "";
  const lead = hasSuggested
    ? "We found this name on your PC. Life calls you by your first name."
    : "Life calls you by your first name.";
  const badPhone = invalidPhone(phone);
  const phoneHint = `<div class="why-row" id="phone-why"${badPhone ? "" : " hidden"}><span class="why">Use international format, like +33612345678, or leave blank.</span><button type="button" class="chip sm quiet" data-clear-phone>Clear phone</button></div>`;
  const phoneOpen = (phone ?? "") !== "" || badPhone;
  const phoneDetails = `<details class="more-opts"${phoneOpen ? " open" : ""}><summary>Add phone number (optional)</summary><div class="more-fields"><div class="field"><label for="phone">Phone (optional)</label><input id="phone" type="tel" placeholder="+33612345678" value="${esc(phone)}" autocomplete="off" aria-invalid="${badPhone ? "true" : "false"}" aria-describedby="phone-why"></div>${phoneHint}</div></details>`;
  const reviewNote =
    typeof youReviewNotice === "string" && youReviewNotice !== ""
      ? `<div class="why" role="status">${esc(youReviewNotice)}</div>`
      : "";
  return `${mark()}<h2 class="q">Is this you?</h2><p class="lead">${lead}</p>${reviewNote}<div class="field"><label for="name">Name</label><input id="name" value="${esc(name)}" autocomplete="off"></div><div class="field"><label for="email">Email (optional)</label><input id="email" type="email" value="${esc(email)}" autocomplete="email"></div>${phoneDetails}<div class="priv">Life uses your name, email and phone to know which messages and mail are yours.</div>`;
}

export default null;
