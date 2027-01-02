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
    // bun lint writes them; formatting them would make every prune a diff.
    "scripts/gates/lint-suppressions/**",
    "**/*.{md,mdx,yml,yaml,html,toml}",
  ],
};
