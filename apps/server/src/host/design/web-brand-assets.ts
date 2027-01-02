import { readFileSync } from "node:fs";

import mark from "../../../../../assets/brand/life-l.svg" with { type: "file" };
import dmSans from "../../../../../assets/fonts/DMSans.ttf" with { type: "file" };

import tokensCss from "../../../../../assets/brand/tokens.css" with { type: "file" };

/** Brand design tokens CSS with the remote Google Fonts `@import` stripped so host pages stay offline-only. */
export const BRAND_TOKENS_CSS = readFileSync(tokensCss, "utf-8").replace(
  /^@import .*$/mu,
  ""
);

/** Life's L mark SVG recoloured to `currentColor` so host pages can tint it. */
export const BRAND_MARK_SVG = readFileSync(mark, "utf-8").replace(
  /fill="[^"]*"/u,
  'fill="currentColor"'
);

/** Brand inline assets shared by host web UIs (overview and Windows setup). */
export const BRAND_INLINE_ASSETS: Record<
  string,
  { body: string; type: string }
> = {
  "/life-l.svg": { body: BRAND_MARK_SVG, type: "image/svg+xml" },
  "/tokens.css": { body: BRAND_TOKENS_CSS, type: "text/css; charset=utf-8" },
};

/** Brand static file assets shared by host web UIs (bundled font). */
export const BRAND_STATIC_ASSETS: Record<
  string,
  { file: string; type: string }
> = {
  "/DMSans.ttf": { file: dmSans, type: "font/ttf" },
};
