// Matter and repair walk views for Floorplan's packaged Life preview.
globalThis.lifeProductStyle = `
.life-local #ask { display: none; }
#life-product { color: var(--text); background: var(--raise); }
@media (min-width: 1150px) {
  :root { --panel-w: 424px; }
}
.life-view { --tone: #85b9ff; padding: 19px 21px 26px; font: 14px / 1.48 var(--sans); color: var(--text); overflow-wrap: anywhere; }
[data-area="memorize"] { --tone: #c6a9ff; }
[data-area="act"] { --tone: #70d8ac; }
[data-area="shared"] { --tone: #edbd84; }
[data-theme="light"] .life-view { --tone: #265da1; }
[data-theme="light"] [data-area="memorize"] { --tone: #7348ac; }
[data-theme="light"] [data-area="act"] { --tone: #067052; }
[data-theme="light"] [data-area="shared"] { --tone: #94561a; }
.life-view button,
button.life-link { padding: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; background: none; border: none; }
.life-view button:focus-visible,
.life-view summary:focus-visible,
button.life-link:focus-visible { outline: 2px solid var(--tone, var(--text)); outline-offset: 2px; }
.life-top,
.life-tabs { display: flex; align-items: center; justify-content: space-between; }
.life-top { margin-bottom: 15px; }
.life-top button { font-size: 13px; color: var(--text-2); }
.life-top button:hover { color: var(--text); text-decoration: underline; }
.life-tabs { gap: 1px; margin-bottom: 14px; border-bottom: 1px solid var(--hair-2); }
.life-tabs button { padding: 5px 0 10px; font-size: 13px; font-weight: 550; color: var(--text-2); letter-spacing: -0.25px; border-bottom: 2px solid transparent; }
.life-tabs button:last-child { font-weight: 400; color: var(--text-3); }
.life-tabs button.chosen,
.life-tabs button:hover { color: var(--tone); border-color: currentColor; }
.life-view input { width: 100%; padding: 11px 12px; font-size: 13px; color: var(--text); outline: none; background: var(--raise); border: 1px solid var(--hair-2); border-radius: 10px; }
.life-view input:focus { border-color: var(--tone); }
.life-view h2 { margin: 8px 0 10px; font: 600 20px / 1.22 var(--sans); letter-spacing: -0.65px; }
.life-view h3 { margin: 19px 0 4px; font-size: 13px; color: var(--text); }
.life-view p { margin: 5px 0 12px; color: var(--text-2); }
.life-view strong { font-weight: 570; }
.life-view small { display: block; margin-top: 3px; font-size: 12px; line-height: 1.45; color: var(--text-2); }
.life-view .life-start,
.life-view .life-row { display: flex; gap: 10px; align-items: center; width: 100%; padding: 11px 0; }
.life-view .life-start { padding: 12px 13px; margin: 12px 0 19px; color: var(--tone); background: color-mix(in srgb, var(--tone) 9%, transparent); border-radius: 13px; }
.life-start small { margin-top: 1px; }
.life-view .life-row { line-height: 1.37; border-top: 1px solid var(--hair-2); }
.life-view .life-row:hover,
.life-view .life-start:hover,
button.life-link:hover { color: var(--tone); background: var(--hair); }
.life-view a.life-file { color: inherit; text-decoration: none; }
.life-arrow { margin-left: auto; font-size: 20px; color: var(--text-3); }
.life-id,
.life-view .life-origin { font: 12px / 1.6 var(--mono); color: var(--tone); }
.life-view ol { padding: 0 0 0 20px; color: var(--text-2); }
.life-view li { padding: 3px; }
.life-view li::marker { font-family: var(--mono); color: var(--tone); }
.life-view blockquote { padding: 2px 0 2px 12px; margin: 14px 0; font-size: 16px; color: var(--tone); letter-spacing: -0.3px; border-left: 2px solid var(--tone); }
.life-view aside { padding: 13px; margin: 15px 0; font-size: 13px; background: var(--hair); border-radius: 12px; }
.life-view aside strong { color: var(--tone); }
.life-view .life-summary { margin-top: 18px; }
.life-view .life-summary summary { color: var(--tone); }
.life-view .life-summary summary:hover { text-decoration: underline; }
.life-view .life-crumb { font-size: 12px; color: var(--tone); }
.life-view .life-crumb:hover { text-decoration: underline; }
#panel .life-uses { margin: 4px 16px 12px; font-size: 13px; }
#panel .life-uses summary { cursor: pointer; }
#panel .life-uses button { display: block; margin: 5px 0; width: 100%; }
.life-view summary { padding: 8px 0; font-size: 13px; cursor: pointer; }
.life-view details { border-top: 1px solid var(--hair-2); }
.life-view details p,
.life-view .life-file { font-size: 13px; }
.life-view code { font: 12px var(--mono); }
.life-view button.life-link,
button.life-link { padding: 10px 12px; font-size: 13px; color: var(--text); background: var(--raise); border-radius: 10px; }
#panel [data-ext] button.life-link { margin: 6px 16px; }
@media (max-width: 760px) {
  .life-view { padding: 14px 16px; }
  .life-top { margin-bottom: 8px; }
  .life-view .life-start { margin: 8px 0 12px; }
  .life-view h2 { font-size: 17px; }
}
.life-id { flex-shrink: 0; white-space: nowrap; }
.life-row > span:not(.life-id) { min-width: 0; }
.life-local:has(.life-view):not(.no-panel)
  :is(#svg, #context, #zoom, #loading, #empty) { visibility: hidden; }
#life-path { display: none; }
body:has(.life-view):not(.no-panel) #life-path { position: fixed; top: var(--hh); right: calc(var(--pw) + 6px); bottom: 16px; left: 12px; display: flex; align-items: safe center; justify-content: center; overflow: auto; }
.life-board { width: min(100%, 360px); padding: 9px 6px; }
.life-heading { margin: 0 0 17px; font-size: 25px; font-weight: 620; letter-spacing: -1px; }
.life-board button { --tone: #85b9ff; position: relative; display: block; width: 100%; padding: 16px 19px; font-family: var(--sans); color: var(--text); text-align: left; cursor: pointer; background: var(--surface); border: 1px solid var(--hair-2); border-radius: 18px; }
.life-board button[data-area="memorize"] { --tone: #c6a9ff; }
.life-board button[data-area="act"] { --tone: #70d8ac; }
.life-board button[data-area="shared"] { --tone: #edbd84; padding: 12px 19px; margin-top: 22px; background: transparent; border-style: dashed; }
.life-board button:focus-visible,
.life-board button:hover,
.life-board button[aria-pressed="true"] { background: color-mix(in srgb, var(--tone) 7%, var(--surface)); border-color: var(--tone); }
.life-name { display: flex; gap: 11px; align-items: center; font-size: 18px; font-weight: 570; letter-spacing: -0.45px; }
.life-name svg { width: 22px; height: 22px; fill: none; stroke: var(--tone); stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.life-board small,
.life-stop { display: block; margin: 6px 0 0 33px; font-size: 13px; line-height: 1.42; color: var(--text-2); }
.life-stop.here { font-weight: 600; color: var(--tone); }
.life-board button:is([data-area="capture"], [data-area="memorize"]) { margin-bottom: 32px; }
.life-board button:is([data-area="capture"], [data-area="memorize"])::after { position: absolute; top: 100%; left: 29px; width: 1px; height: 32px; content: ""; background: linear-gradient(var(--tone), var(--text-3)); }
.life-board button:is([data-area="capture"], [data-area="memorize"])::before { position: absolute; top: calc(100% + 20px); left: 26px; width: 6px; height: 6px; content: ""; border-right: 1px solid var(--text-2); border-bottom: 1px solid var(--text-2); transform: rotate(45deg); }
body.in-flow:has(.life-view) #life-path { bottom: 96px; }
body.in-flow:has(.life-view) #flowbar { top: auto; bottom: 16px; gap: 6px; max-width: 380px; padding: 10px 12px; }
body.in-flow:has(.life-view) #flowbar .ft > *:not(.dots, .fk) { display: none; }
body.in-flow:has(.life-view) #flowbar .fk { font-size: 11px; }
@media (max-width: 960px) {
  .life-view { padding: 16px; }
  .life-board button { padding: 12px 14px; }
  .life-board .life-heading { font-size: 21px; }
  .life-board button:is([data-area="capture"], [data-area="memorize"]) { margin-bottom: 26px; }
  .life-board button:is([data-area="capture"], [data-area="memorize"])::after { height: 26px; }
}
@media (max-width: 700px) {
  body:has(.life-view):not(.no-panel) #life-path { right: 12px; bottom: min(56vh + 14px, 494px); }
  .life-board { display: grid; gap: 5px; max-width: 420px; }
  .life-board .life-heading,
  .life-board button[data-area="shared"],
  .life-board button::before,
  .life-board button::after,
  .life-stop:not(.here) { display: none; }
  .life-board button:is([data-area]) { display: block; padding: 8px 11px; margin: 0; }
  .life-board button[data-area="shared"] { display: none; }
  .life-name { gap: 7px; font-size: 14px; }
  .life-name svg { width: 16px; height: 16px; }
  .life-board small,
  .life-stop { margin: 2px 0 0 23px; font-size: 11px; }
  body.in-flow:has(.life-view):not(.no-panel) #life-path { top: calc(var(--hh) + 62px); }
  body.in-flow:has(.life-view) #flowbar { top: calc(var(--hh) + 2px); bottom: auto; left: 50%; width: calc(100% - 16px); padding: 4px 8px; }
  body:has(.life-view) #panel { height: min(56vh, 480px); }
}
.life-board.life-domains { width: min(100%, 560px); }
.life-domains .life-heading { display: flex; align-items: baseline; gap: 10px; }
.life-domains .life-heading button { width: auto; font: inherit; padding: 0; color: var(--text-2); background: none; border: none; }
.life-domain-list { display: grid; gap: 7px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 205px), 1fr)); }
.life-domain-list button { font-size: 14px; font-weight: 560; padding: 12px 14px; border-radius: 12px; }
.life-domain-list small { font-weight: 400; font-size: 12px; margin: 5px 0 0; }
.life-domain-list button[aria-pressed=true] { border-color: var(--text-2); }
.life-top .life-crumb { color: var(--tone); }
@media(max-width: 760px) {
  .life-domain-list { grid-template-columns: 1fr 1fr; }
  .life-domain-list button { padding: 9px; font-size: 12px; }
  .life-domain-list small { display: none; }
  .life-domains .life-heading { margin-bottom: 9px; font-size: 17px; }
}
.life-stop:hover { text-decoration: underline; }
.life-stop { padding: 3px 0; }
.life-view .life-tabs button:last-child.chosen { font-weight: 560; }
#life-product .bl { font-size: 13px; }
@media (max-width: 999px) {
  #life-product .bl { display: inline; font-size: 12px; }
  #life-product.btn { width: auto; padding: 0 11px; }
  #life-product svg { display: none; }
}
@media (max-width: 460px) {
  #life-product .bl { display: none; }
  #life-product svg { display: block; }
  #life-product.btn { width: 44px; padding: 0; }
}
.life-view .life-start + .life-start { margin-top: -12px; }
.life-view .life-start.matter-start { color: var(--text); border: 1px solid var(--hair-2); background: var(--surface); }
.life-view .matter-start:hover { border-color: var(--tone); }
.life-view .matter-option { display: block; width: 100%; padding: 11px 13px; border: 1px dashed currentColor; border-radius: 11px; font-size: 13px; color: var(--detour); }
.life-view .matter-option:hover { background: var(--hair); }
.life-view .matter-option strong { display: block; }
.life-view, .matter-map { --detour: #f2b967; }
[data-theme="light"] :is(.life-view, .matter-map) { --detour: #935308; }
.matter-row[data-area="capture"] { --tone: #85b9ff; }
#flowmenu { max-height: calc(100dvh - 104px); overflow-y:auto; }
.repair-nav { display:flex; flex-wrap:wrap; gap:4px; margin: 7px 0 16px; }
.repair-nav button { padding:7px 10px; font:550 13px var(--sans); border-radius:9px; background: transparent; color: var(--text-2); border:1px solid transparent; }
.repair-nav button:hover { border-color:var(--hair-2); }
.repair-nav button[aria-current] { color:var(--tone); background:color-mix(in srgb,var(--tone) 10%,var(--surface)); border-color:color-mix(in srgb,var(--tone) 40%,transparent); }
.repair-head { font-size:12px; color:var(--text-2); }
.life-view .repair-context { font-size:13px; color:var(--text-2); }
.life-view .repair-review h3 { color:var(--tone); margin:14px 0 4px; }
.life-view .repair-review h3:last-of-type { color:var(--detour); }
[data-theme="light"] .matter-row[data-area="capture"] { --tone: #265da1; }
body:has(.matter-other[aria-pressed=true]) #flowbar .fk::after { content: " · Paused"; }
.matter-map { width: min(100%, 652px); padding: 12px; font: 14px/1.3 var(--sans); color: var(--text); }
.matter-map h2 { margin: 0 0 16px; font: 600 24px/1.14 var(--sans); letter-spacing: -.8px; }
.matter-row { --gap: clamp(24px, 4vw, 60px); display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); align-items: center; column-gap: var(--gap); position: relative; }
.matter-row + .matter-row { margin-top: 14px; }
.matter-row:first-of-type { font-size: 12px; color: var(--text-2); }
.matter-row button { font: inherit; color: inherit; position: relative; text-align: left; border: 1px solid var(--hair-2); background: var(--surface); border-radius: 13px; padding: 10px 12px; display: flex; align-items: center; gap: 12px; cursor: pointer; }
.matter-row button strong { font-size: 14px; font-weight: 570; letter-spacing: -.18px; display: block; }
.matter-row button small { font-size: 12px; color: var(--text-2); display: block; margin-top: 3px; }
.matter-row button b { font: 550 12px var(--mono); border: 1px solid color-mix(in srgb, var(--tone) 28%, transparent); border-radius: 50%; width: 25px; height: 25px; flex: none; display: grid; place-items: center; color: var(--tone); }
.matter-row .matter-other { --tone: var(--detour); border-style: dashed; }
.matter-row button:is(:hover,:focus-visible,[aria-pressed=true]) { border-color: var(--tone); background: color-mix(in srgb, var(--tone) 8%, var(--surface)); }
.matter-row button[aria-pressed=true] { box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone) 14%, transparent); }
.matter-row button[aria-pressed=true] :is(b,strong) { color: var(--tone); }
.matter-row button:focus-visible { outline: 2px solid var(--tone); outline-offset: 3px; }
.matter-row:not(:last-child) .matter-main::after { content: ""; position: absolute; height: 14px; width: 1px; left: 24px; top: calc(100% + 1px); background: var(--text-3); }
.matter-row:not(:last-child) .matter-main::before { content: ""; position: absolute; border: solid var(--text-3); border-width: 0 1px 1px 0; width: 5px; height: 5px; transform: rotate(45deg); top: calc(100% + 6px); left: 21.5px; }
.matter-row .matter-other::before { content: ""; position: absolute; width: var(--gap); right: calc(100% + 1px); top: 50%; border-top: 1px dashed var(--text-3); }
.matter-row .matter-other[aria-pressed=true]::before { border-color: var(--detour); }
.matter-row:has([aria-pressed=true]) .matter-main::after { background: var(--tone); }
.matter-row:has(.matter-other[aria-pressed=true]) ~ .matter-row button:not(:hover,:focus-visible) { opacity: .53; }
#life-path:has(.matter-map) { container-type: inline-size; }
@container (max-width: 550px) {
  .matter-map { padding: 8px 5px; }
  .repair-nav { gap:2px; margin:4px 0 9px; }
  .repair-nav button { padding:7px 5px; font-size:12px; }
  .matter-map h2 { font-size: 18px; margin-bottom: 8px; }
  .matter-row { --gap: 16px; }
  .matter-row button { padding: 8px; gap: 5px; min-height: 44px; }
  .matter-row button small,.matter-row button b { display: none; }
  .matter-row button strong { font-size: 12px; }
}
@media(max-width:700px) {
  body.in-flow:has(.life-view) #life-path:has(.matter-map) { bottom: min(56vh + 14px, 494px); }
}
`;
globalThis.lifeProductWalk = (ctx) => {
  const {
    button,
    byId,
    caseRows,
    cases,
    chapters,
    evidence,
    flows,
    h,
    hk,
    rows,
    section,
    seek,
    stage,
  } = ctx;
  // A vertical reading order in Product. Architecture keeps Floorplan's native dependency layout.
  const symbols = {
    act: "M5 19 19 5M6 5h13v13",
    capture: "M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",
    memorize: "m2 8 10-5 10 5-10 5z M2 12l10 5 10-5 M2 16l10 5 10-5",
    shared:
      "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  };
  const reviewStep = (walk, item, step) => {
    if (!item.proposal) {
      return "";
    }
    const next = chapters[chapters.indexOf(walk) + 1];
    const proceed =
      next && step === walk.steps.length - 1
        ? button(
            "start",
            next.id,
            `Continue to ${h(next.title)} →`,
            "life-start"
          )
        : "";
    return `<div class="repair-review"><h3>Proposed rule</h3><p>${h(item.proposal)}</p>
      <h3>Still unverified</h3><p>${h(item.unknown)}</p></div>${proceed}`;
  };
  const matterPage = ({ step, isAlternate, flow }) => {
    const walk = flows[flow];
    const item = walk.steps[step];
    const choice = isAlternate ? item.branch : item;
    const other = isAlternate ? item : item.branch;
    const introPrefix = walk.intro ? h(walk.title) : "Matter";
    const repairContext = walk.intro
      ? `<p class="repair-context">Fictional repair · ${h(walk.intro)}</p>`
      : "";
    const quoteBlock = isAlternate
      ? ""
      : `<blockquote>“${h(item.quote)}”</blockquote>`;
    const togglePrefix = isAlternate ? "Return to the example" : "What if…";
    const toggleLabel = `<strong>${togglePrefix} </strong>${h(other.title)} →`;
    const evidenceFootnote = walk.intro
      ? `Code at ${h(walk.revision)} and separate fixtures. No live run of the repair.`
      : "Fictional example based on code and separate tests. No live conversation or payment.";
    const journeyBlock =
      item.journeys.length > 0
        ? `<h3>Related journeys</h3>${rows(item.journeys)}`
        : "";
    return `<div class="life-id">${introPrefix} · ${step + 1} of ${walk.steps.length} · ${h(item.area)}</div>
      <h2>${h(choice.title)}</h2><small>${h(choice.note)}</small>
      ${repairContext}
      ${quoteBlock}
      ${walk.intro ? "<h3>Current behavior</h3>" : ""}<p>${h(choice.outcome)}</p>
      ${button("toggleBranch", "", toggleLabel, "matter-option")}
      ${reviewStep(walk, item, step)}
      <aside><strong>What the evidence shows</strong><p>${h(choice.proof ?? item.proof)}</p><small>${evidenceFootnote}</small></aside>
      <h3>Explore the decision</h3>${caseRows(item.cases.map((name) => cases.find((entry) => entry.item.title === name)))}
      ${section(
        "In the product",
        item.behaviors.map((id) => byId.get(id))
      )}
      ${journeyBlock}
      ${evidence(item)}`;
  };
  const chapterNav = (walk) => {
    if (!walk.intro) {
      return "";
    }
    const tabs = chapters
      .map((c) => {
        const currentAttr = walk === c ? 'aria-current="step"' : "";
        return `<button type="button" data-chapter value="${hk(c.id)}" aria-label="${hk(c.title)}" ${currentAttr}>${h(c.tab)}</button>`;
      })
      .join("");
    return `<div class="repair-head">Repair appointment · ${chapters.indexOf(walk) + 1} of ${chapters.length}</div><div class="repair-nav">${tabs}</div>`;
  };
  const drawMatter = (page) => {
    const walk = flows[page.flow];
    const card = (item, i, other) => {
      const choice = other ? item.branch : item;
      const isActive = page.step === i && Boolean(page.isAlternate) === other;
      const number = other ? "" : `<b>${i + 1}</b>`;
      const cls = other ? "matter-other" : "matter-main";
      return `<button type="button" class="${cls}" value="${i}" aria-pressed="${isActive}">
        ${number}<span><strong>${h(choice.title)}</strong><small>${h(choice.note)}</small></span></button>`;
    };
    const steps = walk.steps
      .map(
        (item, i) =>
          `<div class="matter-row" data-area="${item.area.toLowerCase()}">${card(item, i, false)}${card(item, i, true)}</div>`
      )
      .join("");
    stage.innerHTML = `<div class="matter-map" data-area="act">${chapterNav(walk)}<h2>${h(walk.example)}</h2>
      <div class="matter-row"><span>Example path</span><span>What could change?</span></div>${steps}</div>`;
    stage.onclick = (ev) => {
      const target = ev.target.closest("button");
      if (target && "chapter" in target.dataset) {
        seek(0, target.value);
        stage.scrollTop = 0;
        stage.querySelector("[aria-current]")?.focus({ preventScroll: true });
      } else if (target) {
        seek(
          Number(target.value),
          page.flow,
          target.classList.contains("matter-other")
        );
        stage
          .querySelector('[aria-pressed="true"]')
          ?.focus({ preventScroll: true });
      }
    };
    const next = document.querySelector("#fl-next");
    if (next && page.step < walk.steps.length - 1) {
      next.title = page.isAlternate ? "Return to the example" : "Next step";
      next.setAttribute("aria-label", next.title);
    }
    requestAnimationFrame(() => {
      stage
        .querySelector('[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest" });
    });
  };
  return { drawMatter, matterPage, symbols };
};
