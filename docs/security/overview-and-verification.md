# Security: Overview, encryption, and verification

## Choose what leaves your computer

| Your choice | What happens |
| --- | --- |
| **Set up later** on a fresh install | Setup skips AI, agents and automatic drafts. Local collection can still run. Pairing, updates and services you enable can still use the network. |
| Connect AI during first setup | Agents start with **Full Access**. **Draft my replies** starts on unless you switch it off before choosing a provider. Connecting later can enable agents but leaves the draft setting alone. |
| Enable automatic drafts | Your provider processes the chat and related context to prepare a reply. Life waits for your approval to send that draft. Turning drafts off leaves other AI processing in place. |
| Choose **Isolated** | New supported work uses Pi with OpenRouter in a [restricted workspace](../../apps/server/src/agent-service/runtimes/isolated-access.ts) with approved Life lookups. The model still receives results included in its conversation. Stop earlier work separately. |
| Choose local transcription | Speech recognition runs on your computer. AI memory processing can still send the transcript. Cloud transcription sends audio and may send names to Microsoft through OpenRouter. |
| Share diagnostics | Setup progress, usage and error reporting are separate choices, off on a fresh install. Existing choices survive upgrades. |

For example, consider a reply to a friend. Life checks approval on its own draft route. A Full Access agent can
also use other apps and websites with your account's permissions. Life's send check cannot enforce approval
inside those apps. If you choose to stay signed in to a website, agents with the required permissions can
read from that account again without another sign-in prompt. Sign out in **Settings** → **Security** → **Saved logins**.
See [agent access and tools](agents.md#agents), [the tool guard tests](../../apps/server/src/agent-service/runtimes/tool-guard.test.ts)
and [the setup defaults](../../apps/server/src/host/setup/init.ts)
(`initialChangesOf` and `engineChangesOf`).

[Model choices](models.md#models) determine who processes your data. OpenRouter and the selected host see the request.
Life checks [retention information](../../apps/server/src/models/providers/openrouter-catalog.ts) before recommending
models. A zero retention policy limits storage after processing. Exceptions can apply, and a model marked
**May keep a copy** can retain even unflagged messages. Cloud speech has its own routing rules below.

## Follow a request from your phone

1. **Pairing.** Keep both the short code and the QR image private. The short code can authorize an
   [ordinary connector](../../apps/server/src/host/connector/oauth.test.ts). Phone access also requires a short-lived
   secret in the QR image, which works once, for 5 minutes. Asked by the owner, an agent may show the owner a
   picture of the QR code from the computer's screen in the owner's own thread, without opening it, so it reaches no model
   provider; after one use or 5 minutes the kept picture opens nothing. A phone already paired can show the QR code for a
   new one ([`POST /phone/new-phone-code`](../../apps/server/src/host/http/new-phone-routes.ts)): that phone first checks it is the owner, the computer
   answers the phone's own app over the Mac link alone, and no agent or other app gets it. The phone keeps no copy. Anyone who scans it in those
   5 minutes gets a phone's full access, so show it to your new phone only. [`provePairing` and `spendPairing`](../../apps/server/src/host/connector/oauth.ts)
   check the proof and bind the phone's connection identities to a revocable grant.
2. **Connection.** [The native link](../../apps/server/src/host/connector/mac-link.ts) uses iroh to encrypt traffic
   end to end between the phone and computer. It can use a direct path or pass encrypted packets through
   an n0 relay. The relay can observe IP addresses, endpoint IDs, timing and traffic volume. The host checks
   [the endpoint grant](../../apps/server/src/host/connector/link-admission.ts) and [request credentials](../../apps/server/src/host/http/auth.ts).
3. **Notifications.** Ordinary pushes carry opaque IDs and delivery information. The phone fetches the words
   from your computer. For an iPhone Live Activity, [`sealActivity`](../../apps/voice-server/src/push/protected-activity.ts)
   encrypts the snapshot with a separate AES-256-GCM key for each phone. If the pairing or key cannot be
   verified, delivery stops. [The relay rejects plaintext snapshots](../../apps/push-relay/encrypted-activity.test.ts).
   Apple and the relay still see delivery metadata. Once decrypted, text can appear on your Lock Screen.
4. **Revocation.** Removing a phone blocks new authenticated requests and triggers token cleanup. It cannot
   recall delivered content or wipe a lost device. See [connection tests](../../apps/server/src/host/connector/mac-link.test.ts)
   and [cleanup during an outage](../../apps/server/src/phone-push/voice-server-push.test.ts).

The optional hosted web address uses a separate path. [The web relay](../../apps/web-relay/relay.ts) reads the
requested hostname to route the connection. [Your computer terminates TLS](../../apps/server/src/host/http/web-address.ts).
The operator handles DNS and can see connection metadata. See [Network](network.md#network) for other connection
options, including configurations where a third party terminates HTTPS.

## Check what is encrypted on disk

| Data | Protection and limits |
| --- | --- |
| Working memory, archives and host credentials | [`commitMemory`](../../apps/server/src/memory/store/commit-memory.ts) refuses a Git remote. [Private file writes](../../apps/server/src/core/secret.ts) restrict access. These files can contain plaintext. Enable full-disk encryption on your computer and protect the signed-in account. Programs running as you can still read files you can read. |
| Mac folder encryption | Needs macOS 26 or later. [A new Life is encrypted](../../apps/mac/Sources/MacRecovery/StorageNewLife.swift) at its first launch from Applications, while its folder is still empty: no approval, copy or backup first. If macOS refuses, Life starts unencrypted and Settings says so. For a Life that already has files, only the owner’s paired phone can start the move. The phone or this Mac’s window can confirm deletion. Life stores the APFS volume key in the login Keychain for unattended restarts and seals another copy with the recovery key. On a new Life that key is made when the server first starts, and the copy is sealed shortly after. Programs running as the owner can still read the mounted files. With FileVault off and automatic sign-in on, someone holding the whole disk may recover the key. The original stays readable until the owner deletes it. Deletion does not erase snapshots or old disk blocks. |
| Windows folder encryption (EFS) | On Windows editions and NTFS volumes that support Encrypting File System (EFS), once backups are on, verified on this computer (including voice backups when recordings exist), and you have saved the recovery key, [Life encrypts its machine folder](../../apps/server/src/host/platform/storage-encryption-windows.ts) (`%LOCALAPPDATA%\Life`, excluding non-personal `Logs\` and `tray\`) at startup before helpers open stores, marks folders for inheritance, and sweeps moved-in and restored files. A new install needs none of that first: [its empty folder is encrypted](../../apps/server/src/host/windows/encrypt-new-install.ts) before setup opens, and one that can't be stays plain and is tried again at each start while the owner's folder is empty. Life keeps a copy of the account's EFS certificate and private key in `%LOCALAPPDATA%\Life Storage`, outside the encrypted folder, locked with the recovery key (AES-256), one for each key and certificate it has used; they stay on this computer. Backups via restic read decrypted bytes as your user and stay portable to another computer. **Not covered:** `Logs\` and `tray\` stay outside; file and folder names remain readable (and some names carry a person or project); resetting the Windows account password as an administrator or reinstalling Windows loses the EFS key (import that copy into Windows with the recovery key as its password, or restore from backup); without the recovery key or a backup nothing opens the files; programs running as the signed-in user can still read everything; EFS is absent on Windows Home and non-NTFS file systems (reported truthfully as off, never as protected). |
| Recognized passwords, keys and codes | [Text and speech filters](../../apps/server/src/core/redact.ts) mask recognized patterns on protected paths. They can miss secrets. The original message or recording can remain readable. |
| Codes you explicitly save in Vault | The [Apple](../../apps/ios/Kit/Sources/LifeMessaging/VaultKey.swift) and [Android](../../apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/VaultKey.kt) apps use device keys and user authentication. The [computer](../../apps/server/src/host/backups/code-saves.ts) stores encrypted recovery copies and sees IDs, sizes and deletion records. Keep your Vault recovery key separately. |
| Optional backups | [Life encrypts snapshots](../../apps/server/src/host/backups/backup.ts) with restic before storing them in your chosen folder. Local staging can contain plaintext, especially after an interruption. Regular backups exclude designated secret files. [Moving to another computer](../../apps/server/src/host/backups/move-handoff.ts) can transfer selected credentials in a separate encrypted snapshot. |

Authentication depends on the action. Vault can accept a device passcode and reuse a recent check.
Releasing a saved Mac password for unlock or an administrator command requires Face ID or Touch ID on
[iPhone](../../apps/ios/Kit/Sources/MacLink/MacPassword.swift) or strong biometrics on
[Android](../../apps/android/app/src/main/kotlin/com/ericedouard/life/signin/MacPassword.kt), over the paired link.
A general [owner verification prompt](../../apps/server/src/host/owner-requests/face-id-check.ts) trusts the paired
app's response. It does not give the server independent proof of a fingerprint or face scan.

[Deleting from memory](../../apps/server/src/memory/delete-from-memory.ts) keeps stable references so Life can
hide summaries that cite deleted information. Some thread fields are scrubbed in place. See
[where the data is](data-storage.md#where-the-data-is) for what survives and how an older backup can bring it back.

## Verify a download or inspect a relay

For a download from [GitHub Releases](https://github.com/eric-edouard/life/releases), run this command
with the actual filename, then compare the reported workflow and source revision with the release.

```sh
gh attestation verify Life.apk --repo eric-edouard/life
```

[GitHub's attestation](https://docs.github.com/en/actions/concepts/security/artifact-attestations) ties
the file's digest to a build. The [release workflow](../../.github/workflows/release.yml) attests new desktop
packages and Android APKs. An unchanged file carried forward can point to an earlier build. A missing
attestation leaves that check unverified. A verified build can still contain bugs. The check does not establish that a second build will produce identical bytes.

| What you install | What to check |
| --- | --- |
| Mac | Developer ID signature, notarization and [update signature checks](../../scripts/release/check-mac-update.ts). A manually published build can lack GitHub provenance. |
| Windows | Verify the download's attestation. The Windows packages have no publisher signature. |
| Android | The [release jobs](../../.github/workflows/android-release.yml) separate building from signing. [The APK check](../../apps/android/release/check.sh) compares the signer with the pinned fingerprint. |
| iPhone | [TestFlight delivery](../../scripts/release/testflight-delivery.ts) uses Apple signing and distribution. The desktop and APK attestations do not cover the installed iPhone app. |
| Bundled browser | Life pins a [Chrome for Testing distribution](../../scripts/packaging/browser-cft.ts), removes Widevine and signs the Mac copy, including its helpers. [Before launch](../../apps/server/src/host/platform/browser-platform.ts), Life checks the Mac signer or hashes of selected Windows files. |

The [release privacy audit](../../docs/releasing.md#release-privacy-audit) calls for independent review of the
candidate commit. [Release tooling](../../scripts/release/release-notes.ts) checks the recorded verdict.
[The host inventory test](../../scripts/gates/what-leaves.test.ts) checks named destinations against the list below.
Neither check observes all runtime traffic. Audit the revision you intend to run.

### What can I verify about the hosted relays?

The [push relay](../../apps/push-relay/WIRE.md) and [web relay](../../apps/web-relay/WIRE.md) publish their protocols,
source and deployment files. [`release_relay`](../../tools/release-main.sh) labels each image with a commit,
checks service health and can [restore the prior image and configuration](../../tools/relay-rollback.sh).

Check the [latest Relay proof run](https://github.com/eric-edouard/life/actions/workflows/relay-proof.yml).
A successful run compares both fleets as reported by Fly with clean Linux builds of that run's commit.
No successful run means there is no verified comparison. A failed or delayed check can also mean the
release is behind main. Check the observation times and source revision before relying on an older receipt.

[The verifier](../../scripts/release/relay_proof.py) fetches images by digest and checks each layer's bytes.
It compares the base layers, application files and permissions, image startup settings and selected
machine settings, including the web relay's data mount. It ignores build timestamps. Only a match for
both services produces a signed JSON receipt. To retrieve it without a GitHub login, substitute the
successful run's commit for SHA and check the run number in the file against the Actions URL.

```sh
sha=SHA
curl -fsS "https://api.github.com/repos/eric-edouard/life/commits/$sha/check-runs?check_name=Relay%20receipt" |
  jq -ej '.check_runs[0].output.summary | select(type == "string")' > relay-proof.json
gh attestation verify relay-proof.json --repo eric-edouard/life \
  --signer-workflow eric-edouard/life/.github/workflows/relay-proof.yml \
  --source-ref refs/heads/main --source-digest "$sha" --deny-self-hosted-runners
```

GitHub signs the receipt. This relies on Fly's API and GitHub's runners. It cannot establish which
machine handled a specific request, what secrets or live volume contents it had, or what changed after
the observation. Life still encrypts Live Activity text before sending and routes unopened TLS through
the web relay. The services can see metadata and can delay or interrupt delivery.
