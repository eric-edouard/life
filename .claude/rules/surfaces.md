---
paths:
  - "apps/ios/**"
  - "apps/mac/**"
  - "apps/android/**"
  - "apps/server/src/host/windows/setup/**"
  - "apps/design/**"
  - "docs/design/**"
  - "apps/server/src/host/outputs/report*.ts"
  - "apps/server/src/host/night/nightly*.ts"
  - "assets/brand/**"
---

# What he sees: product, brand, designs

Start from `.claude/skills/life-ui-ux-design/SKILL.md`; `docs/design/sources-of-truth.md` is the lookup.
Optional SwiftUI references in `.claude/skills/` include `apple-motion-feel`, `liquid-glass`, `liquid-glass-motion`, `swiftui-ui-patterns`, `swiftui-animation`, `mobile-ios-design`, `swiftui-performance-audit`, `debugging-instruments` and `argent-profiler`.

- Nightly mail's exception is in the brief; the report implementation is documented in `docs/operations.md`,
  "The nightly report".
- Setup has a Mac twin (`apps/mac`, `SetupSteps/`) and a Windows twin (`host/windows/setup/`): a setup fix changes both, or
  its PR says why the other needs nothing. A page one lacks is in `MAC_ONLY` (`setup-state.js`) with its reason.
- Three apps: iPhone and Mac (`apps/ios/`, one codebase) and Android (`apps/android/`). Every change a person sees is
  designed and checked on all three (AGENTS.md, "Three apps, one change").
- Brand token copies and literals are checked by `scripts/gates/brand.test.ts`; the tokens win over global brand skills.

- The Mac serves designs from the live checkout, fast-forwarded to main every minute. Catalog the dated file and
  give its link: `https://designs.ericedouard.com/#/<path under docs/design>`.
- A published design catalog change reaches an idle phone on its next landed answer or its next coming forward
  (`refreshDesignCatalog`), read beside the thread, never ahead of it; no push carries it.

- Every answer block is its own SwiftUI view drawn with Life's tokens (owner's pick); the app has no A2UI renderer. Swift token discipline is tracked as listed (`LIFE_LISTED=1`) by `scripts/gates/design-system.test.ts`; brand token drift (`scripts/gates/brand.test.ts`) keeps blocking. The legacy `docs/design/system/` HTML mirror is archived for history only.
- The overlay boundary in the brief is enforced by `scripts/gates/thread-covers.test.ts`, at
  `apps/ios/Life/Root/OutsideThread.swift`.
- A passing notice for the whole app is a toast: post it to `Toasts` (`apps/ios/Life/Toasts/`), never draw one. A copy
  button's own "Copied" stays in place.
- Every copy-pasteable text block on a card (every `text` need unless `copy: false`, and any draft he has to paste
  himself, tracked in #2856) gets the native `CopyButton` view (round glass button + 2 s "Copied" capsule) by
  default, never a plain uncopyable box (owner's ruling, 9 Dec 2026).
- Setup is one flow on two computers: a fix to one names its twin (`apps/server/src/host/windows/setup/`, `apps/mac/Sources/LifeApp/SetupSteps/`) and does both.
- Use the existing live-proof procedure in the brief for implemented changes; the PR records the actual request,
  log and screenshot comparison, never personal data in the repo.

## Independent visual review (LLM judgment, never gated)

- For substantial autonomous UI work (new screens, interaction flows, layout redesigns or motion), run a back-to-back builder ↔ independent UI reviewer loop; skip minor tweaks (copy, single-token/spacing or narrow bug fixes) without justification.
- Builder captures the screen that changed, once, on the device where it changed most, using synthetic/inert data; add the other mode, iPhone Duo, Mac or Android only where this change could look wrong there, and a short clip when motion matters (the owner, 29 Dec 2026: full picture sets were the biggest wait before landing). Name what was not looked at. Captures stay local, never committed.
- Pick an independent reviewer (a fresh session, never the builder) via `model-router` (`--task design`), with the design skill the brief names for its model.
- Limit the reviewer's scope strictly to the captures, the flow's goal and `.claude/skills/life-ui-ux-design/SKILL.md`: visual, hierarchy, contrast, spacing, motion and UX feedback only — no code reading, edits or architecture review.
- Keep **one warm reviewer session** across back-to-back rounds of the same review to save tokens, re-capturing only affected screens/flows; stop early when it looks right (2–3 rounds max). Builder overrides reviewer advice that conflicts with explicit owner picks.

## Live owner design iteration (fast loop)

- When the owner is iterating live on small UI tweaks, skip the independent reviewer. Keep up to two warm simulators open in T3's Device panel (`device_open`) for side by side checks of appearance or layout.
- Reuse one persistent Debug `DerivedData` path (e.g. `derived/ios-dev`) for fast incremental `xcodebuild` + `simctl install` + `agent-device open`, so each tweak appears live in seconds.
- Defer full repo checks until the owner is happy with the batch of tweaks, then close the session cleanly.

## Owner UI rulings (21 Dec 2026)

- **Floating pills:** one glass, `Glass.bar`, for every pill, menu and round button over a page, words on it or not (Android: `JumpPill`, the composer's fill). A gate refuses another (`one-floating-glass`, the owner, 31 Dec 2026).
- **Dictation's Send sends:** in Life's thread and in a chat alike, Send during a recording sends its words as they land; Stop keeps them in the field (the owner, 31 Dec 2026). Unsure words and a message to translate still wait for him.
- **A dictation for Life, away from its chat:** the bottom bar (`DictationBar`, the owner, 1 Jan 2027), over the foot of the page in front and never over the thread. A page with its own fixed foot says its room (`dictationBarOverFoot`; Android `SaysFootRoom`). Out of the app: `DictationLiveActivity` on iPhone, `DictationService`'s notification on Android.
- **Composer chrome:** slightly lighter Liquid Glass (`Metrics.Opacity.barTint = 0.18`), symmetrical outer padding (`Metrics.Spacing.s`), calm focused top padding (`Metrics.Spacing.m`) aligned with `+`, unfocused left breathing room (`Metrics.Spacing.xs`).
- **Send button:** Lucide `arrow-up` (`size: 20`, weight `2.2`), hidden when empty and idle; fades in (`.opacity` on `Motion.keyboard`) inside a locked frame when typing, dictating, or sending, pushing the mic left; in a chat with no draft open its slot is held by the sparkle, so the mic never moves.
- **Loading & dictation:** keep the `Palette.tint` disc lit around Stop's `.regular` spinner; use a visible `track:` ring on inverted `SendKey`'s `.regular` spinner; no muted grey tentative words; while his computer hears a dictation its words show in the field as he speaks, settled ones never changing, and the final ones replace them without a fade (`DictationPreview`; Android `LiveWords`, 1 Jan 2027); otherwise a dictation's words fade in where they land, the words already there never redraw, and the field ends scrolled to them (`LandedWords`, 29 Dec 2026); keyboard stays put when starting dictation (focused stays up, unfocused stays down).
- **Composer errors:** every error inside the composer wraps its content in the reusable concentric translucent `ComposerErrorCard` (`Palette.fg.opacity(0.04)` + `0.5 pt` hairline, `outerRadius - inset`); single-line `.threadCaption` title + muted subtitle, single-line `.fixedSize()` action chip (no mic icon), compact circular `×`.
- **iPhone Duo rail & icons:** in the rail, Pendant above Settings on every tab and pushed page; elsewhere Settings top left and the Pendant top right of each tab (`PhoneControls`, the owner, 23 Dec 2026); no pendant paired here or held by another paired phone, no Pendant button and the others close up, pairing is in Settings (27 Dec 2026); two system buttons side by side, never merged (`ToolbarSpacer(.fixed)`), the system's own glass and gap; Settings uses Lucide's minimalist 6-tooth gear (`lucide-static 1.89.0`).
- **An action moves nothing already on screen** (31 Dec 2026): what it takes away fades and keeps its room, and what it brings waits for that room or for the next thing that moves the page anyway. A window over a long list grows, never slides, while it is looked at. Name what must stand with `.stands(as:)` and prove it over every drawn frame with `FlowTest.nothingMoves` (MS23), also in a screen that scrolls, at the pace the network really has.
- **Chat rows:** Drawing a row only looks things up. Prepare searches, sorting and indexes once when the data changes.
- **Links:** subtle blue (`sky` for web/system, `Palette.ai` for `life:`), clean solid underline on the label only, non-wrapping `↗` with a hair space (`\u{2060}\u{200A}\u{2197}`) and no underline on the arrow.
- **Fast phone iteration:** skip pushes, unit tests, and reviews until the owner ends the batch; copy edited Swift files into `~/Library/Caches/life-build/install-build` and run warm incremental Release USB builds straight to the iPhone (`devicectl`).

- **Thread rhythm & glow:** Follow the numbered `#1–#15` scroll & composer acceptance grid in `docs/design/thread-scroll-acceptance.md` whenever editing `ThreadView`, `AskComposer`, `ChatComposer`, or `RootView`'s bottom bar. `lineSpacing: 9`, owner bubble padding `18×14` (single-line) and `18×18` (multi-line, `height > 32 pt`), `speakerGap: 28`, `turnGap: 20` (visually `~30 pt` matching `speakerGap`), consecutive interrupting owner bubbles grouped at `12 pt`, streaming AI answers render live through `MarkdownView(isLive: true)` with frozen settled blocks, healed incomplete tail syntax, and ~30 fps coalescing (owner, 25 Dec 2026), a circular Liquid Glass Lucide `arrow-down` (`Glyph.arrowDown`) scroll-to-bottom button floats above the composer once scrolled `> 1` screen height up (while Life's unread words start above the screen, the catch-up pill takes its place, 27 Dec 2026), and original `OnboardingAmbientGlow()` sits behind the main chat.
- **Wake-word ("Hey Life") composer & sent bubbles:** Live pendant listening/confirming lives inside the composer pill (not a separate bubble in the thread; only `.ended` error/offline notices appear in the thread). While active, `+` and the audio visualizer disappear; live pendant words fill the stacked top area (`"Hey Life…"` placeholder until words arrive), and the bottom foot row shows the animated `HeyLifeMark` bars while listening or the standard `Spinner(size: .small)` while confirming/transcribing + status label on the left with `×` cancel + `↑` send (`SendKey`) on the right. Sent pendant bubbles (`spoken != nil`) use the exact same bubble styling as regular owner bubbles, always show the full transcript (no `"Show full transcript"` / `"Show opening"` toggle), and display a quiet right-aligned `.meta` caption underneath: `Glyph(.wave, size: 12)` + italic `From the pendant`. Live Activity stays active even in-app; its Answered state uses `"Answered"` as an eyebrow title, a compact 3-line answer preview, and `"Tap to show more"`.
