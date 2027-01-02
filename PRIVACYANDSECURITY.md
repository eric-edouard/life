# Privacy and security

**Your memory lives on your Mac or Windows PC. You can pair your phone without connecting AI.**

To keep your data away from AI providers, choose **Set up later**, keep speech recognition local
and leave cloud AI disconnected. Only connect sources you want Life to copy. Pairing, updates and
connected services can still use the internet. Sharing setup progress, usage and errors is off by default.

## What does AI see?

If a friend texts about a medical appointment, Life can send that chat and related details to your
provider to update your memory or draft a reply, even before you ask.

Claude or ChatGPT processes requests under your account terms. With OpenRouter, both OpenRouter and
the model host see them. Life recommends models that normally discard requests after processing.
Safety exceptions apply. Models marked **May keep a copy** need your approval.

Cloud transcription sends audio to Microsoft through OpenRouter. With local transcription,
connected AI can still receive the transcript.

## Can Life send messages for me?

**Draft my replies** is on by default during setup. Switch it off before choosing AI to skip drafts.
Life waits for your approval to send a suggested reply. Turning off drafts leaves other AI processing on.

**Agents start with Full Access** when you connect AI. They can use files, apps and signed-in accounts,
including sending through other apps without Life’s approval check. **Isolated** in Settings restricts
new supported work to a private workspace and approved Life lookups. Lookup results can still go to the model. Stop existing work separately.

## Who can read my notifications?

Keep pairing codes and QR images private. Your phone and computer encrypt their connection end to end,
even through a relay. Your phone fetches ordinary alert text directly from your computer. Life encrypts
Live Activity text for each iPhone. Delivery services see timing and other metadata. Previews can appear
on your Lock Screen. Remove a lost phone’s pairing to block future access.

## What stays on disk?

Life can encrypt its folder on your computer: memory, message copies, recordings and its keys. A new
install does it by itself before setup, on macOS 26 or later and on Windows editions and NTFS drives that
support it, so not on Windows Home. If yours can't, Life says so. An install that already has files needs a
verified backup and a saved recovery key first. Windows then does it by itself. On a Mac you approve it
once on your phone, and the old readable copy stays until you delete it.

Programs running as you can still read these files while you are signed in, even after you quit Life. Turn on
FileVault or BitLocker too, and lock your computer when you leave. Life always encrypts Vault saves and
backup snapshots.

## What does deletion remove?

Life leaves selected content out of future answers and scrubs some text in place. It keeps references
so it can hide summaries that used that content. Originals can remain in source apps, archives and
local history. Restoring an older backup can bring a memory back.

[Who receives what and how to switch it off](docs/security/what-leaves.md#what-leaves-the-mac) ·
[Verify downloads and relays](docs/security/overview-and-verification.md#verify-a-download-or-inspect-a-relay) ·
[Report a vulnerability](SECURITY.md#reporting-a-vulnerability)
