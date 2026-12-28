# Optional Mac access without repeated prompts [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/mac-optional-access
PRs: #6289

## Outcome

Finish setup on the Mac alone. Minimize privileged actions, keep feature consent separate, and never ask for a password to confirm identity or sign in to AI. A user at the keyboard should have no phone requirement to configure ordinary Mac features. A user away from a locked Mac needs a second trusted device for remote unlock. The desktop client can use the existing device authentication capability for local confirmations. Let macOS choose Touch ID or password for protected OS operations. No extra biometric check before an OS dialog.

## Walkthrough

1. Keep Welcome, the single early Full Disk Access offer with skip and verified return, inline identity then AI, and pair or pair later. Existing grant skips repeat work. A refusal leaves Google, new WhatsApp messages and backup available. No power, remote unlock or account-password prompt inserted. No change to pairing, restore, recovery key precedence or connector scope.
2. On completion open the existing overview. No second wizard. Offer power from Computer and the Mac menu. Keep the existing fresh Mac default of normal sleep. No automatic change to an existing installation. Pair later leaves local power and local OS settings usable. Keep remote unlock discoverable through the Mac menu and phone Settings. Don't enable it for viewing a page.
3. At the Mac choose plugged-in wake. Only use the existing process-bound idle assertion on known external power when safe. The screen may sleep. Normal lid sleep, manual sleep, quit, battery and thermal relief still work. Desktops get no lid option. Only positive laptop evidence enables the stronger closed-lid option. That action alone can invoke the existing narrow system grant. Check an existing grant before requesting. Cancel keeps the earlier choice and offers the standard option without another prompt. No automatic retries of authorization. Never remove an existing admin rule just to select a weaker mode.
4. For remote unlock, if unpaired offer pairing or Not now before any helper action. If paired and opted in, reuse UnlockStep. Show only the current missing prerequisite and one action. Register on explicit opt-in, guide background approval if required, then Accessibility if missing. Check live status on return, including unknowns and errors. Only once both are confirmed describe finishing in Life on the phone. Do not claim the phone holds the password based on Mac readiness. Use existing biometric storage on the paired phone and existing per-action approval. On no biometrics, cancellation, offline, refusal or unpair, ordinary local setup remains usable. No Mac credential storage, password transport change, new credential collector, credential replay, new admin route or wider daemon rights.
5. Decline before opting in does nothing. Not now while this visit's activation is pending must undo the switch and stale return intent. Preserve an existing user's working configuration. OS grants stay under the user's control. Reopen through Settings to continue. Don't keep routing a partial optional choice into the first-run wizard. Never mark missing, failed or unknown access ready. Screen recording remains separate from remote unlock.
6. Reuse existing PowerStep cards, UnlockStep rows, settings and overview controls. Align iOS, Android and Catalyst labels to actual effective mode. Keep desktop approval restrictions for remote unlock, screen control and admin commands. Windows power uses its own non-admin controls and never gains Mac prompts. No change to agent behavior or authorization boundaries.

## State and recovery

Keep host.neverSleep for on/off. Distinguish plugged-in and closed-lid intent independently of installed permission so switching to the less powerful option never re-prompts. Use a single additive optional local preference through the host's existing power writer or machine state. Absent preference preserves prior granted behavior. No destructive migration. Honor explicit off, do not report an idle assertion as a verified closed-lid hold. Use the same policy for the watcher, overview, setup status and settings. No new credentials, telemetry or network destinations. Never clear a hold from another tool. Retain the current approved OS prompt for advanced power only, without collecting the login password in Life. A local authentication success cannot authorize an arbitrary administrator operation.

## Milestones

- [x] Power · Update host power policy, settings and status. Prove plugged in, battery, heat, unknown hardware, no grant, granted, refusal, downgrade, explicit off, manual sleep and Windows regression cases.
- [x] Mac · Guide optional power and remote unlock paths using existing components. Test missing phone, decline, registration errors, revoked or existing grants, repeated activation, close, restart and phone handoff.
- [x] Clients · Align the existing computer sleep controls on both phones and Catalyst, verify policy and wording, and keep macOS-only work off Windows.
- [ ] Proof · Check focused tests and rendered views on the build Mac, hosted gates and independent review. Use synthetic data only. Ship via the normal door. Separately record the signed fresh VM walkthrough once available, preserving the original comparison. VM results cannot prove hardware Touch ID, closed-lid behavior or real paired-device unlock.

## Outcome record

The Mac menu now opens Keep Mac awake and Unlock from phone. The Mac waits for a verified helper and Accessibility before offering activation, so there is no early switch to undo. Cancellation requests cleanup only for a helper staged during that visit. The optional host.pluggedInOnly preference is saved with the power switch by the settings gate. Local setup uses no Life password field. Phone biometrics and per-use approvals are unchanged.

The independent plan review passed. Review found a stale init probe and a risk of claiming that a Mac can sleep before its hold is lifted. The shared policy helper now serves init tests and runtime. A remaining sleep hold takes precedence over the requested mode on the Mac and both phone clients. The Mac mini passed 103 setup logic and 32 rendered tests and 22 shared phone tests. Synthetic power, Windows policy, settings command, overview, Mac step and finish-window tests passed. Signed hardware prompts, phone pairing and the fresh VM recording remain separate live checks. No credentials were used.
