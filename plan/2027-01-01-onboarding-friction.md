# First run after choosing Set up later [IMPLEMENTING]

Created: 2027-01-01
Updated: 2027-01-01
Branch: t3/onboarding-friction-180

Keep the existing onboarding order. Address seven observations from 1.8.0 with isolated fixes.

1. Return Mac setup to the front once after a permission restart. A routine background launch must leave other apps alone.
2. Trace the two local network requests. Prefer loopback for the same Mac where already supported. Preserve remote pairing and explain any necessary separate requests.
3. When a pairing response is interrupted, honor the existing acceptance and retry contract. Recover only if the existing operation is safe to repeat with the same identity. Otherwise give a useful manual retry. Never bypass confirmation or repeat a completed operation. Test transient errors separately from refusal and expiry on both phones.
4. Health must describe what happens without AI, including when provider status is unknown.
5. The empty conversation must offer a way to choose AI when deferred. Check phone clients, the Mac app and the Windows completion state. Preserve the configured experience.
6. Label phone and overall progress separately on both phones. Check both rows visible together.
7. After Android notification denial show the iPhone acknowledgment and continue without granting or immediately re-asking. Check grant, refusal, skip and deliberate retry.

Use existing permission and pairing facts. No new transport, credentials, data migration or consent decisions. Check focused regressions and hosted platform builds. Distinguish source checks from signed-device proof.

## Revision 2

- LifeApp's permission return must bring SetupWindow forward once, reconciling its activation policy with showSetup. Cover a consumed return and background launch. Both Life and Life Desktop use MacLink. Keep mac and relay fields, PairLink checks and the local network gate intact. Explain the two processes in the OS purpose strings. No new loopback link.
- OAuth.swift and LifeOAuth.kt may retry a read (discovery, proof or switches) once on 502, 503, 504, 530, timeout or lost connection. No automatic registration, authorization or token replay. Preserve the offer for user-initiated retry if the outcome is uncertain. Explain that a spent or expired code needs a new one. Test request counts, refusal, cancellation, wrong code and expired grant. Keep oauth.ts unchanged.
- DayPhonePages and Android Day use neutral Health copy when no provider is known. In the shared host Overview pass the saved deferral into aiNodeOf even before integration facts arrive. Test deferred with and without integration, keeping ordinary unread status. Show “Not set up” and “Choose an AI account to start memory.” Avoid treating a label as a provider.
- ThreadView and ThreadScreen must handle an absent agents step. Route deferred users to AI settings, preserve ready chat and avoid claiming readiness while loading. Check existing Windows deferred completion action and Catalyst via shared view. SettingsHome and SetupRow distinguish “On this phone” from “Overall” in the progress text. Check singular and plural. Use Life UI and surface rules on all three apps and record each in PR proof.
- In NotificationsInDay both refusals get “No alerts for now”. Go on records Later. Change my mind reveals Android's existing Allow button after one denial or Open Settings after permanent denial. Refresh once per result, not at launch. Leave shared AskPermission behavior intact. Check refusal revisions, grant and existing location behavior, and use the managed emulator golden flow to deny then continue.

## Scope after tracing the failure

The host had already accepted pairing. Only the subsequent voice switches read needs a new retry.
Retry once after one second on a gateway error or timeout. Leave proof, discovery, registration,
authorization, token exchange and the existing dropped connection handling unchanged. Test a recovered
502, persistent failure, cancellation and refusal. Keep the two Mac network permission decisions separate.

## Milestones

- [x] Inventory · compare the seven recording observations with current callers
- [x] Clients · integrate the scoped corrections and regression tests
- [ ] Proof · verify the diff, hosted checks and independent review before landing
