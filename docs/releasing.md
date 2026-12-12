# Releasing Life.app

How-to for the maintainer: publish a signed release.

The owner's own Life follows main by itself: `tools/release-main.sh` (a LaunchAgent, `install <mail-to>` once) swaps
the Mac app, sends a phone build over the air and deploys the push relay and the web relay for what each merge touches,
10 minutes after the last merge, and mails him a failure or a new phone build. `tools/release-main.sh status` shows the
last release.

The targets and their child credential names are declared in `tools/release-targets.zsh`. Every automatic release uses
one clean, fast-forwarded commit. It runs the two made-up-data headless flows first; the latest completed nightly
failure on that exact SHA vetoes it, while missing nightly results never delay a release.

The Mac swap verifies the installed bundle version, archive, watch and agent service helpers and the first 90 seconds of crashes;
a failure restores and checks the previous app. Each relay captures its running image and that image commit’s
`fly.toml` before deployment, restores both on a deploy or health failure, then probes recovery. The phone feed
stages its IPA, manifest and build metadata together, keeps the prior set, and restores and verifies that download on
failure. This never downgrades the app already installed on a phone. Two consecutive verified rollbacks produce one
alert in that cycle; a healthy release resets the streak. Logs and failure messages pass through credential masking.

A relay deploys from its own folder, its image labelled with its commit:
`fly deploy apps/push-relay -a life-push --remote-only --image-label $(git rev-parse HEAD)` (web relay:
`fly deploy apps/web-relay -a hostedbyme --remote-only --image-label $(git rev-parse HEAD)`), and
`tools/relay-rollback.sh apps/web-relay` (or `apps/push-relay`) puts the previous release back: its image with that
commit's `fly.toml`. The web relay's `relay_data` volume is kept across both; each `fly.toml` holds the same steps.

A release is Life.app signed with a Developer ID under the hardened runtime, notarized and stapled; a zip of it (what
Sparkle downloads, listed in `appcast.xml` with its EdDSA signature) and a DMG holding it; all three published as a
GitHub release (`scripts/release/release.ts`).

## Once, by the maintainer

- A **Developer ID Application** certificate in the release keychain (`~/Library/Keychains/life-signing.keychain-db`,
  in the user's search list; its password is in 1Password, `Life signing keychain`): `scripts/release/release.ts` signs with it
  (`LIFE_SIGN_IDENTITY` overrides). Day-to-day builds can use an Apple Development certificate from `.env`: any Apple-issued
  certificate keeps the app's Keychain items and Full Disk Access across builds, and Sparkle loads only from the same
  team, so a self-signed one does not work.
- An **App Store Connect API key** in 1Password's Agents vault as "App Store Connect API
  key": field `credential` is the `.p8`, plus its key id and issuer id. `scripts/release/release.ts` notarizes with it, writing
  the `.p8` to a temporary file for the length of the run.
- Sparkle's key pair: the generated `generate_keys` binary under apps/mac/Frameworks/bin (after one `bun scripts/packaging/app.ts`). Both halves live in
  1Password's Agents vault as "Life Sparkle EdDSA key" (password: the private half, a base64 seed; public key).
  `scripts/release/release.ts` reads the private half with `op`; the public half is a constant in that script.
- The GitHub repository the releases go to: `LIFE_RELEASES_REPO` (`owner/name`). The app's update feed is its latest
  release's `appcast.xml`.

- Both release jobs embed the public Life EU ingestion token from the GitHub Actions variable
  `POSTHOG_PROJECT_TOKEN`. For a local release, set it at build time. Omit it for a build that sends
  nothing to PostHog even with the switches on. Never use a personal API key.

## Each release

```sh
LIFE_RELEASES_REPO=<owner/name> LIFE_VERSION=x.y.z bun scripts/release/release.ts
```

`bun scripts/release/release.ts build` builds, signs and notarizes everything into `dist/` and publishes nothing;
`bun scripts/release/release.ts publish` publishes what that left there. No argument does both.

`scripts/release/release.ts` carries the app's Google OAuth client from 1Password's document "Life Google OAuth client
(life-oauth-261128)" in the Agents vault (the secret `LIFE_GOOGLE_CLIENT_JSON` on the runner); a day-to-day
`bun scripts/packaging/app.ts` takes `LIFE_GOOGLE_CLIENT` as a file path and says "no Google client in this build" without it.

Before each release, a fresh agent with no memory of the work runs the audit on the release's commit: "Audit this
project: will any of my data leak? Is it safe?" (README, "Yours alone"). Its answer must be "safe"; it goes
in the release's notes.

## From GitHub's runner, attested

PR checks and merge gates run locally, never in GitHub Actions. The sole release exception,
`.github/workflows/release.yml`, runs `scripts/release/release.ts` on GitHub's macOS runner for
each pushed `v*` tag: it builds, attests the zip and the DMG (`actions/attest-build-provenance`), and only then
publishes, so anyone can check that a file was built from that tag by that workflow:
`gh attestation verify Life-<version>.dmg --repo eric-edouard/life`. Running it by hand (`workflow_dispatch`, a version)
is a dry run: it builds and publishes nothing. Run one before the first tag. It needs, in the repository's settings:

- Secrets: `DEVELOPER_ID_P12_BASE64` and `DEVELOPER_ID_P12_PASSWORD` (the Developer ID Application certificate, exported
  from the release keychain), `ASC_KEY_P8`, `ASC_KEY_ID` and `ASC_ISSUER_ID` (the App Store Connect API key),
  `SPARKLE_ED_PRIVATE_KEY` (`generate_keys -x <file>` exports it), `LIFE_GOOGLE_CLIENT_JSON` (the OAuth client's JSON).

A release whose voice server contract changed (`apps/voice-server/openapi.json`) must say so: Life reads the
voice server only through that contract, and an older installed server refuses the new calls.

## Phone builds

Every phone release archives its dSYMs (`scripts/release/dsyms.ts`):

- `bun run install:phone` (`scripts/release/install-phone.ts`): build from a clean standing worktree (`derived/install-build`) and install onto the owner's connected phone over USB/Wi-Fi.
- `bun run install:phone --delivery ota` (`scripts/release/install-phone-ota.ts`): signed over-the-air build uploaded to the phone update feed.
- `bun run install:phone --delivery testflight` (`scripts/release/testflight.ts`): archive, archive dSYMs, and upload to TestFlight's internal group via `asc`.

## A release that migrates stored data

Under the 10 Dec 2026 rebuild ruling, live-data startup migrations (the retired startup migration module) are removed; each PR logs its stored-shape changes in its own file under `docs/plans/2026-12-10-rebuild-data-changes/<pr-or-batch>.md` (one file per PR avoids merge conflicts) for one final migration at the end of the rebuild. Outside a rebuild, any release step runs once from Life.app at its next start before the live checkout is pulled, guarded against checkouts running it on his data.

## A release that changes the connector's values or keys

An app that reads the connector (ChatGPT, Claude) keeps the descriptions it was given when it connected. After such a
release (`names-2026-11` renamed values and output keys, no tool or argument), remove the Life connector in each app
and add it again with a code from `bun life pair`. Until then an old description names values that now return nothing
(`types: ["identity"]`, `["rating"]`) and a saved changes cursor replays his fact-check answers once.
