/**
 * What the phone, the Mac app and Android wrap a card's drawing in, copied from `RichVisualWebKit.swift`
 * (`visual-command.test.ts` compares both), so a preview lays out as the card will.
 */
export const VISUAL_CONTENT_SECURITY_POLICY =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;";

export const VISUAL_BRAND_CSS = `
:root {
  --bg: light-dark(#f3f4f5, #000000);
  --fg: light-dark(#0d0e11, #fff8ea);
  --card: light-dark(#e8e9eb, #0b0c0e);
  --tile: light-dark(#e8e9eb, #111214);
  --sheet: light-dark(#f3f4f5, #000000);
  --paper: light-dark(#fbfbfa, #131416);
  --muted: light-dark(#57544f, #8a867e);
  --faint: light-dark(#6c6964, #85817a);
  --line: light-dark(#d8d9dc, #1f2024);
  --flag: light-dark(#b3412b, #f0896f);
  --ai: light-dark(#33468f, #9aa8ec);
  --ok: light-dark(#2c7a4b, #78b88a);
  --on: light-dark(#f3f4f5, #000000);
  --sans: "DM Sans", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, monospace;
  --tint: color-mix(in srgb, var(--fg) 10%, transparent);
  --glass: color-mix(in srgb, var(--fg) 14%, transparent);
  --wash: color-mix(in srgb, var(--fg) 5%, transparent);
  --control-radius: 12px;
  --block-radius: 18px;
  --panel-radius: 22px;
  --text-thread-body: 17px;
  --text-header: 19px;
  --text-title: 16px;
  --text-body: 15px;
  --text-line: 13.5px;
  --text-heading: 13px;
  --text-meta: 11.5px;
  --scale: 1;
  color-scheme: light dark;
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  font-size: calc(var(--text-body) * var(--scale));
  line-height: 1.42;
  -webkit-text-size-adjust: 100%;
  overflow-x: hidden;
}
html, body, #life-visual-root { display: block !important; }
body, #life-visual-root { color-scheme: inherit !important; }
#life-visual-root { width: 100%; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
svg, img, canvas, video { max-width: 100%; height: auto; }
h1, h2, h3 { font-family: var(--sans); margin: 0; font-weight: 600; letter-spacing: -0.01em; }
p { margin: 0; }
a { color: var(--ai); text-decoration: none; -webkit-tap-highlight-color: transparent; }
button {
  font: inherit;
  color: inherit;
  background: var(--tint);
  border: 0;
  border-radius: 999px;
  padding: 10px 16px;
  min-height: 44px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
}
.card { background: var(--card); border-radius: var(--block-radius); padding: 16px; border: 0; box-shadow: none; }
.tile { background: var(--tile); border-radius: var(--control-radius); padding: 12px; border: 0; }
.stack { display: flex; flex-direction: column; gap: 10px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1; }
.muted { color: var(--muted); font-size: calc(var(--text-line) * var(--scale)); }
.meta { color: var(--faint); font-size: calc(var(--text-meta) * var(--scale)); }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: var(--tint); font-size: calc(var(--text-heading) * var(--scale)); font-weight: 600; }
.quote { border-left: 2px solid var(--line); padding-left: 12px; color: var(--muted); }
.ref {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--tint);
  color: var(--fg);
  font-weight: 500;
  line-height: 1.3;
  vertical-align: baseline;
}
.ref::after { content: "↗"; color: var(--muted); font-size: 0.85em; }
.ref:active { opacity: 0.65; }
.ref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: var(--control-radius);
  background: var(--tile);
  color: var(--fg);
  font-weight: 500;
}
.ref-row::after { content: "↗"; color: var(--muted); font-size: 0.9em; flex-shrink: 0; }
.ref-row:active { opacity: 0.72; }
.flag { color: var(--flag); }
.ai { color: var(--ai); }
.ok { color: var(--ok); }
@keyframes lifeStreamIn {
  from { opacity: 0; transform: translateY(6px); filter: blur(4px); }
  to { opacity: 1; transform: translateY(0); filter: blur(0); }
}
.life-stream-in {
  animation: lifeStreamIn 0.34s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  .life-stream-in { animation: none; }
}
`.trim();

/** The document one card draws, as `RichVisualWebKit.wrappedHTML`; `head` is the preview's own addition. */
export const wrappedVisualOf = (
  fragment: string,
  o: { fontFaceCss?: string; head?: string; isDark: boolean; textScale: number }
) => `<!doctype html>
<html lang="en" data-theme="${o.isDark ? "dark" : "light"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="${VISUAL_CONTENT_SECURITY_POLICY}">
${o.head ?? ""}<style>
${o.fontFaceCss ?? ""}
${VISUAL_BRAND_CSS}
:root { --scale: ${o.textScale}; }
</style>
</head>
<body><life-visual-root id="life-visual-root">${fragment}</life-visual-root></body>
</html>`;
