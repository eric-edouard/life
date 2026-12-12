// Public ingestion token only. Both binaries bind the destination at build time.
const project: string = Bun.env.POSTHOG_PROJECT_TOKEN ?? "";
const version: string = Bun.env.LIFE_VERSION ?? "development";
const semver = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u;
const publicKey = /^phc_[A-Za-z0-9_-]+$/u;
if (project && !publicKey.test(project)) {
  throw new Error("POSTHOG_PROJECT_TOKEN must be a public project token");
}
export const REPORTING_FLAGS = [
  "--define",
  `LIFE_RELEASE=${JSON.stringify(semver.test(version) ? version : "development")}`,
  "--define",
  `LIFE_POSTHOG_PROJECT=${JSON.stringify(project)}`,
];
