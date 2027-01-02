---
title: Hosting services for a fork
description: Optional instructions for developers replacing the hosted services in a fork.
code:
  - tools/fork-life.py
  - apps/web-relay/**
  - apps/push-relay/**
  - apps/voice-server/src/services.ts
  - apps/voice-server/src/push/apns.ts
  - apps/server/src/host/connector/mac-link.ts
  - apps/ios/project.yml
  - apps/android/app/src/main/res/values/firebase.xml
  - scripts/packaging/**
---

Life runs on your Mac or Windows PC and stores your memory locally. The official apps use hosted relays to deliver notifications and provide a public web address, with web traffic staying encrypted until it reaches your computer. You do not need a server or domain to use Life.

Follow this guide only if you maintain a fork and want to operate those hosted services yourself. The patch points a fresh fork at your own domain, relays, and releases. You pay for hosting, the domain, and any required developer memberships.

## Prepare the patch

Install Python 3 and Bun, then run `bun install --ignore-scripts`. Pick two distinct Fly app names, and store two independent 32-byte random hex secrets in your secret manager for `RELAY_KEY` and `RELAY_SECRET`.

With only `RELAY_KEY` exported in your shell, derive its public ID locally and generate the fork patch:

```sh
id=$(cd apps/web-relay && bun -e '
  import { SecretKey } from "@number0/iroh";
  console.log(SecretKey.fromBytes([...Buffer.from(process.env.RELAY_KEY, "hex")]).public().toString())')
unset RELAY_KEY
python3 tools/fork-life.py --domain example.org --web example-web --push example-push \
  --repo example/life --team ABCDE12345 --app org.example.life \
  --relay-public-id "$id" > fork.patch
git apply --stat fork.patch
git apply --check fork.patch && git apply fork.patch
git diff
```

> **Note:** Replace the example values before running the command. For Android, pass `--android-signer` with your release certificate's SHA-256 fingerprint in lowercase hex without colons; otherwise the default fingerprint matches no real build. Keep only public values in the patch.

## Connect your services

1. **Deploy `apps/web-relay`**: Use its patched `fly.toml`, a persistent `relay_data` volume, and dedicated IPv4 and IPv6 addresses. In Porkbun, point both `*` and `relay` at those addresses with A and AAAA records and enable API access for the zone. Set both relay secrets, the Porkbun keys listed in `fly.toml`, and `APP_ID` (your Apple team ID, a dot, and your app ID). Confirm that the iroh ID printed in the startup log matches `$id`.
2. **Configure iPhone pushes (optional direct mode)**: For iPhone alone, place `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPIC` (your app ID), and `APNS_ENVIRONMENT` (`sandbox` or `production`) in the computer's voice `server.env`. Apple pushes then go directly to Apple; if any credential is missing, pushes route through your configured push relay.
3. **Configure Android and `apps/push-relay`**: Replace the three Firebase values in `apps/android/app/src/main/res/values/firebase.xml`, supply `LIFE_FIREBASE_KEY` at build time, and sign with your keystore. Deploy `apps/push-relay` with the production Apple credentials and base64 Firebase service account (`FCM_SERVICE_ACCOUNT`) listed in its `fly.toml`. The push relay requires both sets of credentials even for Android alone.
4. **Sign and build your apps**: Sign your own Apple targets, including the app group, extensions, and Mac Catalyst profile, and build from your fork following `docs/use/install.md` and `docs/releasing.md`. Set `LIFE_RELEASES_REPO` to your fork and supply your own Sparkle keys. Optional Google and Telegram builds take `LIFE_GOOGLE_CLIENT` (file path) and `LIFE_TELEGRAM_APP_JSON`. Leave `POSTHOG_PROJECT_TOKEN` unset, serve your privacy policy at `/privacy`, and receive mail at `feedback@` on your domain.

After setting your Fly secrets, deploy from the repository root and pass your app names explicitly (comments in the deployment files still show upstream examples):

```sh
fly deploy apps/web-relay -a example-web
fly deploy apps/push-relay -a example-push  # skip for direct Apple pushes
```

## Privacy and security

- Reads: The patch generator reads source files locally. Review the diff before building. Keep signing keys and service credentials out of Git.
- Stored: Your web relay keeps address registrations. Your computer keeps the TLS private key.
- Leaves your computer: The device link still uses n0’s public iroh relay. Apple, Google and providers you enable still receive their respective traffic. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You control the builds, DNS and relay credentials.
- Turn it off: Stop your relays and revoke their credentials.
- Limits: This changes a fresh build. It does not migrate an installation or rewrite upstream release automation and tests. Pair a fresh phone, check its web address, trigger a notification and check for updates with the official services blocked. Verify the requests reach your servers.

## Next steps

- [Architecture](architecture.md): review how the web relay, push relay, and host processes connect
- [Contributing](contributing.md): set up a local clone and run tests on your fork
- [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md): check which external services remain active alongside self-hosted relays
