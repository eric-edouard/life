---
title: "Security and privacy"
description: "Where the owner's data is stored, every kind of path out of the computer, and the protection on each path."
code:
  - apps/ios/Kit/Sources/Glance/ActivityKeys.swift
  - .github/workflows/relay-proof.yml
  - .github/workflows/release.yml
  - docs/SECURITY.md
  - apps/ios/Kit/Sources/MacLink/Keychain.swift
  - apps/ios/Kit/Sources/MacLink/MacLinkSecret.swift
  - apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift
  - apps/ios/Kit/Sources/MacLink/PairLink.swift
  - apps/ios/NotificationService/NotificationService.swift
  - apps/push-relay/push.ts
  - apps/push-relay/relay.ts
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/agent-service/runtimes/send-guard-hook.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/core/developer-reporting.ts
  - apps/server/src/core/paths.ts
  - apps/server/src/core/push-id.ts
  - apps/server/src/core/redact.ts
  - apps/server/src/core/restic.ts
  - apps/server/src/core/secret.ts
  - apps/server/src/host/backups/backup.ts
  - apps/server/src/host/backups/export.ts
  - apps/server/src/host/connector/mac-link.ts
  - apps/server/src/host/connector/oauth-store.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/http/server.ts
  - apps/server/src/host/http/web-address.ts
  - apps/server/src/host/owner-requests/answer-result.ts
  - apps/server/src/host/owner-requests/send-on-his-ask.ts
  - apps/server/src/host/setup/setup-reporting.ts
  - apps/server/src/host/windows/update.ts
  - apps/server/src/memory/matters/matter-subject.ts
  - apps/server/src/memory/owner-requests/owner-request-version.ts
  - apps/server/src/memory/owner-requests/send-outcome.ts
  - apps/server/src/memory/store/commit-memory.ts
  - apps/server/src/memory/units/quote-check.ts
  - apps/server/src/models/llm.ts
  - apps/server/src/models/providers/api-routes.ts
  - apps/server/src/models/providers/claude.ts
  - apps/server/src/sources/matrix/matrix-homeserver.ts
  - apps/server/src/sources/matrix/matrix-send.ts
  - apps/web-relay/relay.ts
  - scripts/gates/what-leaves.test.ts
  - scripts/release/release-notes.ts
  - scripts/release/release.ts
  - apps/server/src/host/owner-requests/face-id-check.ts
---

Life stores the owner's memory on the owner's own Mac or Windows PC in local files the owner can open and copy. There is no Life account and no Life server holding a copy of the memory.

Some data must leave the computer: an AI model reads text, a phone receives notifications, and an approved message reaches its recipient. Each outbound path has a specific protection enforced in code wherever possible—no Git remote, tool-free memory model calls, end-to-end encryption, ID-only push notifications, single-use send approval, and encrypted backups.

> **Warning:** Four limits apply by design:
> - The chosen AI provider reads the text sent to it under its own terms.
> - A full-power agent runs with the owner's computer account access; Life's tool guard protects Life itself and does not stop an agent from sending through its own tools.
> - The computer encrypts Live Activity text for each iPhone, and the phone can display it on the Lock Screen.
> - Folder encryption applies on new installs before setup opens on macOS 26 or later and with Windows EFS on supported Windows editions and NTFS volumes (excluding `Logs` and `tray`); existing installs encrypt once backups are verified and the recovery key is saved (automatically on Windows, and after owner approval on macOS 26 or later). Otherwise, Life does not encrypt working files at rest, and on either OS anyone with access to the owner's computer account can read them.

For the complete inventory of outbound hosts, recipients, opt-outs, download verification, and relay source inspection, see [Privacy and security](https://github.com/eric-edouard/life/blob/main/docs/SECURITY.md).

## Steps

1. **Messaging networks** (Outside service): Deliver incoming messages and carry approved sends, chat actions, and any read receipts or typing indicators the owner enabled.

   WhatsApp, iMessage, mail, and other connected networks keep their own copies under their own policies. Any incoming message can contain text disguised as an instruction; later steps control what it is allowed to trigger.

2. **Host on the owner's computer** (Computer): Reads connected sources, builds memory locally, and gates every inbound and outbound path.

   Only the owner's Mac or Windows PC builds memory, so no Life service holds a copy. Every connecting device or assistant requires its own pairing (which the owner can revoke), and the local agent server listens only on the computer itself.

3. **Local data files** (Stored locally): Store memory and owner entries in a local Git repository that refuses to commit if a remote is configured.

   Before every commit, code inspects the repository's remotes and aborts if any exist so data cannot be pushed elsewhere. Deleted messages and old note versions are stored in a separate local archive. Deleting an item hides it across all Life reads, though the original can still exist in the source app, archive, Git history, or older backups. See [Deletion and correction](deletion.md).

4. **Keys and sign-ins** (Stored locally): Keep computer secrets in private files excluded from daily backups, and iPhone secrets in Keychain.

   One central list in code names every secret file and folder: sign-in keys, the phone link key, web address keys, and the backup password. On macOS, each file is readable only by the owner's account. Daily backups exclude them; a planned computer move creates a separate encrypted transfer copy containing the address transfer, non-phone assistant grants, OpenRouter key, and live voice keys.

   On iPhone, the pairing secret, saved website logins, and any saved computer password are stored in Keychain. The computer password requires Face ID or Touch ID on every read, never syncs, and becomes unreadable if enrolled faces or fingerprints change.

5. **Chosen AI provider** (Outside service): Receives text for model calls under the owner's own account and cannot access Life's files directly.

   The owner selects the provider—a Claude or ChatGPT subscription, or an API-key service—making the largest outbound path always the owner's choice. Before memory calls, Life strips lines matching passwords, codes, key blocks, bank accounts, and card numbers (pattern-based, so it can miss unlabeled secrets). Memory calls receive no tools, and code verifies returned quotes against the source.

   On OpenRouter, Life selects zero-retention hosts whenever a model has one. Models that may retain data are flagged and receive nothing until the owner explicitly picks them. See [AI accounts and models](ai-models.md).

6. **Work origin check** (Computer): Treats incoming messages as data and restricts work started solely by an unknown person's words to read-only access.

   Code recomputes agent power on every turn from who initiated the work. A turn gets full power when the owner started it or it involves someone the owner knows. If only an unknown person's words triggered it, the agent can read through Life's tools but cannot use a shell, open files, or write. Because models can be misled by untrusted text, downstream limits do not rely on model judgment alone. See [Agent permissions](agent-limits.md).

7. **Agents held to drafts** (Computer): Instructs agents to hand outgoing replies over as drafts rather than sending directly.

   No code prevents a full-power agent from sending through its own tools—Life's pre-tool check protects Life itself—because a full-power agent runs with the owner's computer access. Read-only turns (for stranger-triggered work) cannot send at all. See [Agent permissions](agent-limits.md).

8. **Owner approval** (Owner): Authorizes one exact draft to one specific chat, once; silence never sends.

   The owner reviews the recipient and exact text before tapping **Send**. Life verifies the draft is unchanged immediately before sending, and if the outcome is uncertain, reports that it may have gone without retrying. A paired assistant can also approve an ordinary draft.

   In one shorter path, an explicit request from the owner (or forwarded through a paired assistant to Ask Life) to send a message counts as approval unless the owner enabled ask-before-send or the recipient is uncertain. See [Draft approval and sending](approved-send.md).

   The owner can also instruct Life (for example via a standing instruction) to verify their identity before answering or acting. Life then sends a card confirmed in a Life app with Face ID, Touch ID, fingerprint, screen lock, or Mac password; no identity check runs unless requested.

9. **Push relay and Apple** (Outside service): Deliver ID-only push notifications to iPhone and Android, plus encrypted snapshots for iPhone Live Activities.

   Ordinary notifications carry only the phone token, a fixed-list type, a priority level, and a coded ID through the push relay and Apple or Google. The phone fetches the actual text from the computer over the encrypted link, falling back to fixed wording such as "Life needs your answer" if unreachable.

   For iPhone Live Activities, the computer compresses the snapshot (request, current step, first line of the answer, and up to 3 working agents) and encrypts it with AES-256-GCM under a per-iPhone key. The push relay and Apple see only ciphertext, delivery metadata, and a fixed start alert. The key stays with the pairing on the computer and in the iPhone Keychain (plus a non-backed-up copy so the widget can render after first unlock). Turning off Live Activities in iPhone Settings clears those tokens on the computer. Android builds its ongoing notification locally and never sends its text through the relay or Google. See [Notification privacy](notification-privacy.md).

10. **Owner's phone** (Phone): Pairs by QR code to read from the computer and return the owner's answers.

    The QR code carries the computer's identity and a code valid for 5 minutes. After pairing, the host remembers the phone's keys and rejects unknown devices. The first page of the chat list is stored encrypted on iPhone. Removing a lost phone in Settings revokes its access and clears its Apple, relay, and Android push tokens. See [Encrypted phone connection](private-connection.md).

11. **Encrypted phone connection** (Outside service): Connects phone and computer directly or through a public iroh relay that cannot read the traffic.

    Both devices encrypt traffic with their own keys; when a direct path is unavailable, the iroh relay forwards encrypted bytes. The iroh relay sees both IP addresses, device IDs, timestamps, and data volume. The Android app uses the same connection. See [Encrypted phone connection](private-connection.md).

12. **Web address and assistants** (Outside service): Lets a paired assistant such as Claude or ChatGPT reach Life through a zero-knowledge web relay.

    The web relay reads only the requested hostname and forwards encrypted bytes; only the owner's computer holds the TLS key. Assistants can read and submit owner answers only after pairing, and anything they read goes to that assistant's provider. Published web pages are served from the same address to anyone with the link. See [Assistant access](assistant-access.md).

13. **Encrypted backup** (Outside service): Uploads an encrypted backup to a cloud folder chosen by the owner (off by default).

    The computer encrypts data before writing to the folder, so the cloud provider holds unreadable bytes. Life generates the backup key on the computer; each paired phone saves its own copy, and setup displays the key only when backup is on and no phone will store it. The key is never stored inside the backup—if both the computer and saved key are lost, the backup cannot be opened. See [Encrypted backups and restore](backups.md).

14. **Reports to the developer** (Outside service): Sends fixed error and usage categories with no personal content, off by default with independent switches (existing installs keep their settings).

    Separate switches govern error reports, feature usage, and setup progress (which stops after setup). Each uses a random ID that rotates whenever toggled off and on. Code accepts only fixed-list names and values—no messages, names, accounts, or error text. The EU reporting provider sees IP address and timestamp; builds without a project token send nothing.

15. **Public list of what leaves** (GitHub): Documents every outbound host in `docs/SECURITY.md` and enforces it with an automated test.

    Each entry states what leaves, who receives it, and how to turn it off. The test scans code, scripts, and config for hostnames and fails on any unlisted host (hosts that receive no data are listed separately with a reason). Because the test catches missing hosts but cannot judge descriptions, a fresh agent independently audits every release commit and must return `"safe"` before publication.

16. **Signed releases** (GitHub): Let macOS reject tampered updates and let anyone verify the source commit behind a GitHub build.

    The Mac app and updates are signed and notarized by Apple, and GitHub workflow builds carry public provenance attestations. Windows packages are unsigned, so the Windows app verifies update checksums against the release feed. A separate workflow (`.github/workflows/relay-proof.yml`) compares the public relay source against running Fly images and signs matching verification receipts. See [Signed, verifiable releases](releases.md).

## Next steps

- [Privacy and security overview](../../privacy-and-security/overview.md): user-facing guide to Life's privacy controls and guarantees
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
