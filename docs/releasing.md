# Releasing Life.app

How-to for the maintainer: publish a signed release.

A release is Life.app signed with a Developer ID under the hardened runtime, notarized and stapled; a zip of it (what
Sparkle downloads, listed in `appcast.xml` with its EdDSA signature) and a DMG holding it; all three published as a
GitHub release (`scripts/release.ts`).

## Once, by the maintainer

- A **Developer ID Application** certificate in the release keychain (`~/Library/Keychains/life-signing.keychain-db`,
  in the user's search list; its password is in 1Password, `Life signing keychain`): `scripts/release.ts` signs with it
  (`LIFE_SIGN_IDENTITY` overrides). Day-to-day builds can use an Apple Development certificate from `.env`: any Apple-issued
  certificate keeps the app's Keychain items and Full Disk Access across builds, and Sparkle loads only from the same
  team, so a self-signed one does not work.
- An **App Store Connect API key** in 1Password's Agents vault as "App Store Connect API
  key": field `credential` is the `.p8`, plus its key id and issuer id. `scripts/release.ts` notarizes with it, writing
  the `.p8` to a temporary file for the length of the run.
- Sparkle's key pair: `apps/mac/Frameworks/bin/generate_keys` (after one `bun scripts/app.ts`). Both halves live in
  1Password's Agents vault as "Life Sparkle EdDSA key" (password: the private half, a base64 seed; public key); the
  public key is also the GitHub variable `LIFE_SPARKLE_KEY`. `scripts/release.ts` reads both with `op`.
- The GitHub repository the releases go to: `LIFE_RELEASES_REPO` (`owner/name`). The app's update feed is its latest
  release's `appcast.xml`.

## Each release

```sh
LIFE_RELEASES_REPO=<owner/name> LIFE_VERSION=x.y.z bun scripts/release.ts
```

`LIFE_RELEASE_DRY=1` builds, signs and notarizes everything and publishes nothing.

Set `LIFELOG_HOST_APP` to also put Lifelog Host in the DMG.

A build that reads Google also needs its OAuth client: 1Password's document "Life Google OAuth client
(life-oauth-261128)" in the Agents vault, fetched with `op document get … --out-file` into a temporary file and passed
as `LIFE_GOOGLE_CLIENT`; never commit it. A build without one says "no Google client in this build".

Before each release, a fresh agent with no memory of the work runs the audit on the release's commit: "Audit this
project: will any of my data leak? Is it safe?" (README, "Security and privacy"). Its answer must be "safe"; it goes
in the release's notes.

## From GitHub's runner, attested

`.github/workflows/release.yml`, the repository's one workflow, runs `scripts/release.ts` on GitHub's macOS runner for
each pushed `v*` tag, then attests the zip and the DMG (`actions/attest-build-provenance`), so anyone can check that a
file was built from that tag by that workflow: `gh attestation verify Life-<version>.dmg --repo eric-edouard/life`.
Running it by hand (`workflow_dispatch`, a version) is a dry run. It needs, in the repository's settings:

- Secrets: `DEVELOPER_ID_P12_BASE64` and `DEVELOPER_ID_P12_PASSWORD` (the Developer ID Application certificate, exported
  from the release keychain), `ASC_KEY_P8`, `ASC_KEY_ID` and `ASC_ISSUER_ID` (the App Store Connect API key),
  `SPARKLE_ED_PRIVATE_KEY` (`generate_keys -x <file>` exports it), `LIFE_GOOGLE_CLIENT` (the OAuth client's JSON; the
  workflow writes it to a file).
- Variable: `LIFE_SPARKLE_KEY`, the public key.

A release whose voice server contract changed (`apps/lifelog/apps/server/openapi.json`) updates Lifelog Host first, then
Life: Life reads the voice server only through that contract, and an older Host refuses the new calls.

## A release that migrates stored data

A release that ships a migration (`host/migrate.ts`, written fresh each time) runs it from Life.app at its next start: install the app first
and let it start, then pull the live checkout. A future migration brings its own guard
against a checkout running it on his data.

## A release that changes the connector's values or keys

An app that reads the connector (ChatGPT, Claude) keeps the descriptions it was given when it connected. After such a
release (`names-2026-11` renamed values and output keys, no tool or argument), remove the Life connector in each app
and add it again with a code from `bun life pair`. Until then an old description names values that now return nothing
(`types: ["identity"]`, `["rating"]`) and a saved changes cursor replays his fact-check answers once.
