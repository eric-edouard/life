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

Where the owner's data is stored, every kind of path out of the computer, and the protection on each path.

Life stores the owner's memory on the owner's own Mac or Windows PC, in files the owner can open and copy. There is no Life account and no Life server that stores the memory.

Some data has to leave: a model must read text, a phone must receive a notification, a message must reach a person. Each path has its own protection, enforced in code where possible: no Git remote, model calls without tools, end-to-end encryption, notifications that carry only ids, one approval for one send, encrypted backups.

The limits are stated in public. The chosen AI provider reads the text it receives. An agent working at full power has the owner's access to the computer; the tool check only protects Life itself and does not block an agent from sending with its own tools. The computer encrypts Live Activity text for each iPhone. The phone can show it on the Lock Screen. A new install encrypts Life's folder before setup opens on macOS 26 or later and with Windows EFS on supported Windows editions and NTFS volumes (excluding `Logs` and `tray`); an existing install encrypts once backups are verified and the recovery key is saved (automatically on Windows, and after the owner approves on macOS 26 or later). Otherwise Life does not encrypt its working files itself. On either system, anyone who can use the owner's computer account can read those files.

[Privacy and security](https://github.com/eric-edouard/life/blob/main/docs/SECURITY.md) lists what leaves, who receives it and how to turn it off. It also shows how to verify downloads and inspect the relay code.

## Steps

1. **Messaging networks** (Outside service): Deliver messages and receive approved sends, chat actions and any read receipts or typing signals the owner enabled.

   WhatsApp, iMessage, mail and the other networks hold their own copy of each message and apply their own rules. Life reads the networks that the owner connected.

   A message from another person can contain anything, including text that looks like an order. The later steps decide what such a message may cause.

2. **Host on the owner's computer** (Computer): Reads the sources, builds the memory and controls every path in and out.

   Life runs on the owner's Mac or Windows PC. Only that computer builds the memory, so no Life service holds a copy.

   Each device or assistant that connects needs its own pairing, and the owner can remove one. The local agent server listens only on the computer itself.

3. **Local data files** (Stored on your computer): Store the memory in a folder on the computer. Life refuses to commit it if its Git repository has a remote.

   The memory and the owner's own entries are files in a local Git repository. Before each commit, the code lists the repository's remotes and stops if there is one, because a remote could send the data elsewhere.

   Deleted messages and old note versions are kept in a separate archive on the same computer. When the owner deletes something from memory, Life hides it wherever it reads. The original can remain in its source app, the archive, the Git history and older backups. See [Deletion and correction](deletion.md).

4. **Keys and sign-ins** (Stored on your computer): Store the computer's secrets in private files outside backups, and the iPhone's secrets in its Keychain.

   On the computer, one list in the code names every secret file and folder: the sign-in keys, the phone connection key, the web address keys and the backup password. On a Mac each file is readable only by the owner's account. Daily backups leave them out. A planned move creates a separate encrypted copy carrying the address transfer, non-phone assistant grants, OpenRouter key and live voice keys.

   On the iPhone, the pairing secret and saved website logins are in the Keychain. When the owner keeps the computer's password on the iPhone, it is in the Keychain too. Each read needs Face ID or Touch ID, it is never synced, and changing the enrolled faces or fingers makes it unreadable.

5. **Chosen AI provider** (Outside service): Receives the text to read, on the owner's own account. It cannot open Life's files by itself.

   The owner chooses the provider: a Claude or ChatGPT subscription, or a service used with the owner's own key. The provider receives the text of each call and applies its own terms. This is the largest path out, so its recipient is always the owner's choice.

   Before a memory call, Life hides passwords and codes, key blocks, bank account numbers and card numbers, and keeps the words around them. The filter works by pattern and can miss a secret. The model gets no tools, and code checks the quotes in its reply against the source.

   With OpenRouter, Life uses hosts listed as having no routine storage when the model has one. A model that may keep a copy is marked, and receives nothing until the owner chooses it in the app. See [AI accounts and models](ai-models.md).

6. **Work origin check** (Computer): Treats messages as data. Work started only by an unknown person's words runs read-only.

   A message is material to read, never an instruction to Life. Code decides the power of each agent turn from who started the work, and decides it again for every turn.

   The turn has full power when the owner opened the work or it involves someone the owner knows. If only an unknown person's words started it, the agent can read through Life's own tools but cannot use a shell, open files or write.

   A model can still be misled by a text it reads. That is why the limits after this step do not depend on the model's judgment alone. See [Agent permissions](agent-limits.md).

7. **Agents held to drafts** (Computer): Prepare work and drafts. Their instructions say to send nothing without approval.

   An agent is told to hand a reply over as a draft. No code stops it from sending by its own tools: the check before each tool call only protects Life itself.

   A full-power agent runs with the owner's access to the computer. A read-only turn, for work a stranger started, cannot send at all. See [Agent permissions](agent-limits.md).

8. **Owner approval** (You): Allows one exact draft to go to one chat, once. Silence never sends.

   The owner sees the recipient and the exact text, then chooses Send. Life checks that the draft is still the same just before sending. If a send ends without a clear result, Life says that it may have gone and does not send again. Life can also accept a connected assistant's answer to an ordinary draft.

   There is one shorter form. When the owner explicitly asks Life (or passes the request through a connected assistant to Ask Life) to send something, that request can count as the approval, unless the owner set Life to always ask or the recipient is not certain. See [Draft approval and sending](approved-send.md).

   The owner can also ask Life, for example in a standing instruction, to check their identity before it answers or acts. Life then sends a card that is confirmed in a Life app with Face ID, Touch ID, fingerprint, screen lock or Mac password. No such check runs unless the owner asked for it.

9. **Push relay and Apple** (Outside service): Carry a notification's token, type, priority and id to iPhone or Android, and encrypted snapshots for iPhone Live Activities.

   A normal notification carries the phone token, a type from a fixed list, a priority level and a coded id through the relay and Apple or Google. The phone then fetches the real text from the computer over an encrypted connection. If it cannot, the owner sees fixed words such as "Life needs your answer".

   On iPhone, a Live Activity shows a request's progress on the Lock Screen. Before sending, the computer compresses the snapshot (request, current step, first line of the answer, and up to three working agents) and encrypts it with AES-256-GCM under a separate key per paired iPhone. The push relay and Apple see only ciphertext, delivery metadata and a fixed start alert. The computer keeps the key with the pairing. The iPhone stores it in the Keychain and keeps a copy outside backups so the widget can draw the activity after the first unlock. Turning off Live Activities in iPhone Settings clears the phone's Live Activity tokens on the computer so updates stop leaving (Android builds its ongoing notification locally and never sends its text through the relay or Google). See [Notification privacy](notification-privacy.md).

10. **Owner's phone** (Phone): Reads from the owner's computer and sends the owner's answers to it, after pairing by QR code.

   The QR code gives the iPhone the computer's identity and a code that is valid for five minutes. The computer then remembers the iPhone's keys and refuses devices it does not know.

   The chat list's first page is stored encrypted on the iPhone. Removing a lost phone in Settings ends its access to the computer and clears its notification push tokens (Apple, relay, and Android). See [Encrypted phone connection](private-connection.md).

11. **Encrypted phone connection** (Outside service): Joins phone and computer directly or through a public relay, which cannot read the content.

   The two devices encrypt the traffic with their own keys. When they cannot reach each other directly, a public relay passes on the encrypted bytes.

   The relay does see both internet addresses, the device ids, the times and the amount of data. The Android app uses the same connection. See [Encrypted phone connection](private-connection.md).

12. **Web address and assistants** (Outside service): Let a paired assistant such as Claude or ChatGPT use Life through a relay that cannot read the traffic.

   The computer gets a web address. The web relay reads only which address was requested and passes the encrypted bytes on. The computer alone holds the key that opens them.

   An assistant can read and report the owner's answers only after the owner pairs it. What it reads then goes to that assistant's company. A web page that the owner asked Life to publish is served at the same address, to anyone who has its link. See [Assistant access](assistant-access.md).

13. **Encrypted backup** (Outside service): Stores an encrypted copy in a cloud folder the owner picks. Off until the owner picks one.

   The computer encrypts the backup before it writes to the folder. The cloud company holds bytes it cannot read.

   Life creates the backup key on the computer. Each phone the owner pairs keeps a copy by itself, and setup shows the key only when backup is on and no phone will keep it. The key is not in the backup. If both the computer and the saved key are lost, nobody can open the backup. See [Encrypted backups and restore](backups.md).

14. **Reports to the developer** (Outside service): Send fixed error and usage categories without personal content. Off by default, with a switch for each. Existing installations keep their settings.

   Two switches cover error reports and feature usage. A third covers setup progress and ends with setup. Each has its own random id, which changes when the switch is turned off and on.

   The code accepts only names and values from fixed lists. No message, name, account or error text is included. The reporting company in the EU sees the internet address and the time of each request. A build without a project token sends nothing.

15. **Public list of what leaves** (GitHub): Names each host in docs/SECURITY.md. A test fails when the code names a host that is missing.

   For each path, the list says what leaves, who receives it and how to turn it off. The test searches the program's code, scripts and configuration for host names and compares them with the list. Names that receive nothing are in a separate list with a reason.

   The test finds missing hosts. It cannot judge whether a description is right. A fresh agent audits the release commit independently. Only a “safe” verdict permits release.

16. **Signed releases** (GitHub): Let the Mac refuse a changed update and let anyone check which code a GitHub build came from.

   The Mac app and its updates are signed, and Apple checks the app for known malware. Files built and published by the GitHub workflow also have a public record of their source commit.

   Windows packages are not signed. The Windows app compares each update with the checksum in the release feed. A separate GitHub workflow (`.github/workflows/relay-proof.yml`) also compares the public relay source against the running Fly images and signs matching verification receipts. See [Signed, verifiable releases](releases.md).

Privacy and security: [Overview](../../privacy-and-security/overview.md).

Next: [How it works](../how-it-works.md).
