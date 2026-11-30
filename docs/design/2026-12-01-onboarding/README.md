# Phone onboarding · 1 Dec 2026

[Open the three-way comparison](index.html). Select a state and a theme; each column is a complete phone preview. Scroll inside a phone to read the rest of its turn. Controls demonstrate sample outcomes, not a full interactive onboarding engine.

## Recommendation: A, One quiet list

The phone has one job when it first opens: help Life reach what it needs, without making setup feel compulsory. A keeps the picked card and its five rows together, puts the actual permission action on the right, and makes the outcome visible in place. It uses less vertical space than the other variants. B is easier to scan when labels or translations need more room; C is useful for someone who needs an unmistakable, wide action. C's cost is scrolling past more chrome to reach the next permission.

| | A — One quiet list | B — Open conversation | C — Spacious tiles |
|---|---|---|---|
| Pair and sign-in | One composed card | Headline and bare steps | Large question and grouped detail |
| Access list | Contained, inline Why? | Bare rows, action below | One list of tiles, full-width action |
| Messaging | One compact checklist | Open checklist | Spacious selection tiles |
| Setup interview | Compact question card | Life's words, then choice | Large ask, then a contained prompt |

## State inventory

The gallery has 78 selectable states, 234 phone renderings, or 468 with both themes. Each state is drawn from the same fixture across A/B/C. System surfaces and already-picked main-thread states are intentionally invariant; there is no redesign of the native permission sheet, settled greeting, sent words, or Later row.

| Area | States in the gallery | Source |
|---|---|---|
| First Mac pairing | Before scanning, invalid link, confirm, checking, paired, error, partial success | `Settings/PairingCard.swift` |
| Opening | Reading existing permissions, first greeting, mixed list, all asked | `Onboarding/OnboardingView.swift`, `OnboardingStore.swift` |
| Phone access | Every Why?; saving; notifications on/off/quiet; pendant paired/off/skipped; location Always/half/while open/approximate/off; microphone on/off; Health asked/off | Kit `Onboarding.swift`, `DesignSystem/OnboardingBlocks.swift`, `Pendant/Permissions.swift` |
| iOS asks | Notifications, Focus, Bluetooth, both location asks, microphone, Health, local network and Settings return | Picked [permission design](../2026-11-29-setup-permissions/index.html) |
| Pendant | Looking, pairing, timeout, held by another app, paired | `PendantPairingBox`, Kit `PendantPairing.swift` |
| Apps | No selection, selection, serial sign-in, partial success, none connected, all connected, Later, known-answer skip | `AppsBox`, `OnboardingView.connectNext` |
| Sign-in | Starting, empty and filled field, waiting for code/QR/confirmation, external page, submitting, failed, done, closed | `Life/NetworkSignInCard.swift` |
| Interview and return | Ask, typing, dictation, heard, working, first answer, failed, Later, resume, complete | `OnboardingView`, Kit `Onboarding.swift`, picked turn flow |

## What does not change

- The 29–30 Nov picks: one permission list in the thread; five rows in order; the same round face; per-row Allow or Pair; Why? directly under its row; no per-permission Later. The untouched row waits, and limited or off access points to Settings. Location's two asks are explicit; Health is only *asked* until a read actually arrives.
- Messaging apps are picked together and signed in serially. No permission or sign-in implies consent to send. Known steps are skipped; leaving messaging or the interview makes a counted Later row, not a reminder.
- The current thread, field, display scale, and fixed count/pendant stay. No new app pages, navigation, overlays, or onboarding progress wizard. The only OS overlays shown here are illustrative, and the network's actual webpage is not mocked as an authentication page.

## Library and port

This is a design-only proposal, not a Swift port or owner pick. It composes `AskCard`, `ItemRow`, `QuestionBlock`, `PlaceBlock`, `StepsLine`, the shared thread shell, and the library's small parts with fixed, fictional fixtures. It uses the brand's existing light/dark tokens and type; the gallery's style block is layout only.

The following local compositions correspond to **missing library components** (planned, not registered as built):

- `DesignSystem/SetupRow`: `{access, status, title, line, isOpen, control, detail}`. The same row can be reused under Settings. Its examples are `SetupExample` and the selected options are `ChoiceCards`.
- `DesignSystem/PendantPairingBox`: `{name, phase, reason?, battery?}`. The status appears under the relevant row before additional explanation; no duplicate Pair while busy.
- `DesignSystem/AppsBox`: `{rows: [{network, name, selected, state}], buttonTitle?}`. Preserve the selection while its sign-in queue runs.
- `Settings/PairingCard` and `Life/NetworkSignInSteps`: existing Swift views, composed with the generic card/steps for this proposal. Their matching library ports remain future work. Native sheets are illustrative only, not pixel claims.

Shared library, state registry, Swift and product decisions were not edited. The mock does not take real permissions, scan a code, sign in, submit a credential, or send a message. The code/QR/credential examples are intentionally fake. The proposal is not proof of parity on a physical phone.

## SwiftUI comparison (Debug build only)

Launch the app in a simulator with `-onboardingGallery`. The gallery's two pickers select any of the 78 states and A/B/C; the theme button switches light and dark. The simulated controls work only on the fictional state, never on permissions, pairing, a sign-in or Life's memory.

For screenshots without the gallery toolbar, add `-onboardingCapture -onboardingScene welcome -onboardingVariant A -onboardingTheme dark`. The scene IDs are the same as in this design. These are comparison builds, not changes to the shipped onboarding or a new owner pick.
