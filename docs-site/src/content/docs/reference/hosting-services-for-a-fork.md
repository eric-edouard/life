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

Life already runs on your Mac or Windows PC and stores your memory there. The official apps use hosted services to deliver notifications and provide a public web address. You don’t need to set up a server or register a domain to use these features. Web traffic stays encrypted until it reaches your computer.

Follow this guide only if you maintain a fork and want to operate those services yourself. The patch points a fresh fork at your domain, relays and releases. You pay for hosting, the domain and any required developer memberships.

## Prepare the patch

Install Python 3 and Bun, then run `bun install --ignore-scripts`. Choose two distinct Fly app names. Keep two independent 32-byte random secrets as hex in your secret manager for `RELAY_KEY` and `RELAY_SECRET`. With only `RELAY_KEY` exported, derive the public ID locally.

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

Replace the example values first. For Android, add `--android-signer` with your release certificate’s SHA-256 fingerprint in lowercase hex without colons. Without it, the default fingerprint matches no real build. Only public values belong in this patch.

## Connect your services

1. Deploy `apps/web-relay` with its patched `fly.toml`, a persistent `relay_data` volume and dedicated IPv4 and IPv6 addresses. In Porkbun, point both `*` and `relay` at them with A and AAAA records. Enable API access for the zone. Set both relay secrets, the Porkbun keys listed in the file and `APP_ID` (Apple team ID, a dot and your app ID). Check the startup log’s iroh ID against `$id`.
2. For iPhone alone, put `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPIC` (your app ID) and `APNS_ENVIRONMENT` (`sandbox` or `production`) in the computer’s voice `server.env`. Apple pushes then go directly to Apple. Missing credentials route pushes to your configured push relay.
3. For Android, replace the three Firebase values in `apps/android/app/src/main/res/values/firebase.xml`, supply `LIFE_FIREBASE_KEY` at build time and sign with your keystore. Deploy `apps/push-relay` with the production Apple credentials and base64 Firebase service account (`FCM_SERVICE_ACCOUNT`) listed in its `fly.toml`. It requires both even for Android alone.
4. Sign your own Apple targets, including the app group, extensions and Mac Catalyst profile. Build from your fork using `docs/use/install.md` and `docs/releasing.md`. Set `LIFE_RELEASES_REPO` to your fork and use your own Sparkle keys. Optional Google and Telegram builds take `LIFE_GOOGLE_CLIENT` (file path) and `LIFE_TELEGRAM_APP_JSON`. Leave `POSTHOG_PROJECT_TOKEN` unset. Serve your policy at `/privacy` and receive mail at `feedback@` on your domain.

Deploy from the repository root after setting Fly secrets. Pass your app names explicitly. The comments in the deployment files still show upstream examples.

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
