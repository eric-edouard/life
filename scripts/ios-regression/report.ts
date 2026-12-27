import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AppDiffEntry } from "./built-app";
import { formatAppDiff } from "./built-app";
import type { DiffBounds, MaskRect } from "./pictures";

// Writes readable Markdown and HTML regression reports with side-by-side differing pictures.

export interface ScreenComparison {
  afterRel?: string;
  beforeRel?: string;
  diffBounds?: DiffBounds;
  diffPixels: number;
  diffRel?: string;
  equal: boolean;
  masks: MaskRect[];
  maxChannelDelta: number;
  missingOn?: "base" | "both" | "head";
  name: string;
  sizeChanged: boolean;
  totalPixels: number;
}

export interface ReportInput {
  appDiffs: AppDiffEntry[];
  appDiffSkipped?: boolean;
  baseLabel: string;
  duoNote: string;
  duoReduced?: boolean;
  headLabel: string;
  notCovered: string[];
  outDir: string;
  phoneDeviceType: string;
  screens: ScreenComparison[];
  timings: Record<string, number>;
}

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const fmtSeconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** Writes `report.md` and `report.html` into `input.outDir` and returns their paths. */
export const writeRegressionReport = (
  input: ReportInput
): { htmlPath: string; mdPath: string } => {
  mkdirSync(input.outDir, { recursive: true });
  const differing = input.screens.filter((s) => !s.equal);
  const passed = differing.length === 0 && input.appDiffs.length === 0;
  const caveats: string[] = [];
  if (input.appDiffSkipped === true) {
    caveats.push("built-app diff skipped");
  }
  if (input.duoReduced === true) {
    caveats.push("reduced Duo coverage");
  }
  const verdict = passed
    ? caveats.length > 0
      ? `PASS (partial: ${caveats.join(", ")})`
      : "PASS (zero differences)"
    : "FAIL (differences found)";

  const appSectionText =
    input.appDiffSkipped === true
      ? "SKIPPED (--skip-app-diff)"
      : formatAppDiff(input.appDiffs);

  const mdLines: string[] = [
    `# iOS Regression Report: ${verdict}`,
    "",
    `- **Base:** \`${input.baseLabel}\``,
    `- **Head:** \`${input.headLabel}\``,
    `- **Phone simulator:** \`${input.phoneDeviceType}\``,
    `- **iPhone Duo:** ${input.duoNote}`,
    `- **Screens compared:** ${input.screens.length} (${differing.length} differing)`,
    `- **Built-app comparison:** ${input.appDiffSkipped === true ? "SKIPPED" : `${input.appDiffs.length} differences`}`,
    "",
    "## Timings",
    ...Object.entries(input.timings).map(
      ([label, ms]) => `- ${label}: ${fmtSeconds(ms)}`
    ),
    "",
    "## Built iPhone App Comparison",
    appSectionText,
    "",
    "## Picture Comparison",
  ];

  if (differing.length === 0) {
    mdLines.push("All captured screens matched pixel-for-pixel.");
  } else {
    for (const s of differing) {
      const bounds = s.diffBounds
        ? ` at (${s.diffBounds.x},${s.diffBounds.y} ${s.diffBounds.width}x${s.diffBounds.height})`
        : "";
      const detail = s.missingOn
        ? `missing on ${s.missingOn}`
        : s.sizeChanged
          ? "image dimensions changed"
          : `${s.diffPixels} / ${s.totalPixels} pixels differ (max channel delta ${s.maxChannelDelta}${bounds})`;
      mdLines.push(`- **${s.name}**: ${detail}`);
      if (
        s.beforeRel !== undefined &&
        s.afterRel !== undefined &&
        s.diffRel !== undefined
      ) {
        mdLines.push(
          `  - before: \`${s.beforeRel}\` · after: \`${s.afterRel}\` · diff: \`${s.diffRel}\``
        );
      }
    }
  }

  const maskedScreens = input.screens.filter((s) => s.masks.length > 0);
  if (maskedScreens.length > 0) {
    mdLines.push("", "## Masked Regions");
    for (const s of maskedScreens) {
      for (const m of s.masks) {
        mdLines.push(
          `- **${s.name}** (${m.x},${m.y} ${m.width}x${m.height}): ${m.reason}`
        );
      }
    }
  }

  if (input.notCovered.length > 0) {
    mdLines.push("", "## Not Covered");
    for (const item of input.notCovered) {
      mdLines.push(`- ${item}`);
    }
  }

  const mdPath = join(input.outDir, "report.md");
  writeFileSync(mdPath, `${mdLines.join("\n")}\n`);

  const diffCards = differing
    .map((s) => {
      const imgs =
        s.beforeRel !== undefined &&
        s.afterRel !== undefined &&
        s.diffRel !== undefined
          ? `<div class="tri">
              <figure><figcaption>Base</figcaption><img src="${escapeHtml(s.beforeRel)}"></figure>
              <figure><figcaption>Head</figcaption><img src="${escapeHtml(s.afterRel)}"></figure>
              <figure><figcaption>Diff</figcaption><img src="${escapeHtml(s.diffRel)}"></figure>
            </div>`
          : `<p>Missing on ${escapeHtml(s.missingOn ?? "unknown")}.</p>`;
      return `<section class="card"><h3>${escapeHtml(s.name)}</h3><p>${s.diffPixels} differing pixels (max delta ${s.maxChannelDelta})</p>${imgs}</section>`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>iOS Regression Report — ${escapeHtml(verdict)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 24px; color: #111; background: #fafafa; }
  h1 { margin-top: 0; }
  .pass { color: #0a7a2f; }
  .fail { color: #b42318; }
  .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 16px; margin: 16px 0; }
  .tri { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  figure { margin: 0; }
  figcaption { font-size: 12px; color: #555; margin-bottom: 6px; }
  img { width: 100%; height: auto; border: 1px solid #ddd; border-radius: 6px; }
  pre { background: #f3f4f6; padding: 12px; border-radius: 8px; overflow-x: auto; }
</style>
</head>
<body>
  <h1 class="${passed ? "pass" : "fail"}">${escapeHtml(verdict)}</h1>
  <p><strong>Base:</strong> ${escapeHtml(input.baseLabel)} &rarr; <strong>Head:</strong> ${escapeHtml(input.headLabel)}</p>
  <p><strong>Phone:</strong> ${escapeHtml(input.phoneDeviceType)} · <strong>Duo:</strong> ${escapeHtml(input.duoNote)}</p>
  <h2>Built iPhone App</h2>
  <pre>${escapeHtml(appSectionText)}</pre>
  <h2>Differing Pictures (${differing.length} / ${input.screens.length})</h2>
  ${diffCards || "<p>None — every screen matched pixel-for-pixel.</p>"}
</body>
</html>
`;
  const htmlPath = join(input.outDir, "report.html");
  writeFileSync(htmlPath, html);
  return { htmlPath, mdPath };
};
