// `bun fmt`'s config: Ultracite's preset (imports sorted, es5 commas) on TS, JS, JSON and CSS only.
import ultracite from "ultracite/oxfmt";

export default {
  ...ultracite,
  ignorePatterns: [
    ...ultracite.ignorePatterns,
    ".claude/**",
    "apps/ios/**",
    "apps/voice-server/src/voices/plotly-4.0.0.min.js",
    "docs/design/**",
    // The maps are documentation: no format, lint or dead-code check.
    "floorplan/**",
    // bun lint writes it; formatting it would make every prune a diff.
    "scripts/gates/lint-suppressions.json",
    "**/*.{md,mdx,yml,yaml,html,toml}",
  ],
};
