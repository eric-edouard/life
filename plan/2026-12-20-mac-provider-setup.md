# Mac first setup and ChatGPT sign-in [IN PROGRESS]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/mac-provider-setup

## Milestones
- [x] Private history · The released helper fails before sign-in when Git inherits mandatory SSH commit signing. Set commit.gpgSign false locally in Life's new, private data repository alongside its existing local identity, before its first commit. This covers subsequent automatic commits too. No edit to global settings, keys or existing repos. Keep refusal of occupied folders, atomic creation and remote checks. Test inherited SSH signing with an unusable signer, the first and next commit and unchanged external configuration.
- [x] Mac setup · Never display raw init/ai or model command errors. Retry the failed step, keep maintenance controls out of failed or cancelled first setup, preserve configured controls and make a signed-out model refresh lead to explicit ChatGPT sign-in. Test failed init, retry, cancelled sign-in, model refresh and successful continuation. Keep voice and agent credentials separate.
- [x] Providers · Put Claude and ChatGPT (Codex) first, followed by DeepSeek and the combined choice. Use local marks in Mac cards. Preserve IDs and disclosure, check Windows if shared catalog changes. No unsupported Grok selection or new data route.
- [ ] Delivery · Test released and fixed packaged helpers with isolated homes and simulated SSH signing. Build a local signed notarized private DMG, verify signatures, ticket and content before sharing with the owner. No change to public release, feed, production or installed copy. Land reviewed changes on main.

## Proof
The released 0.14.0 helper failed its first commit in an isolated home with mandatory SSH signing and a missing signing key. The regression test now checks the next commit too. 29 Mac setup tests and 166 server, Windows setup and gate tests passed (7 listed checks skipped). Browser sign-in and the pilot's Mac still need live confirmation.
