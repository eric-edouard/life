# The Mac app says only what a Mac can do [IMPLEMENTING]

Created: 2026-12-29 · Updated: 2026-12-29 · Branch: `t3/unify-duplicates` · PRs: one

Goal: the iPhone and Mac keep sharing their screens, and the Mac stops offering or saying things only an iPhone can do.
The iPhone, Duo and Android don't change. Checked on main `bad33ed0b5` against an older duplicate hunt; most of its
bigger items had landed, and the worst faults left were Mac screens it missed. Plan review done, scope reshaped to one PR.

## The PR

- Admin card: the Mac offers no **Run once**, says "Run this from Life on your phone." while the card is answerable,
  keeps No and Later, never builds `AdminForm`. `LifeStore.runAsAdmin` refuses there too (the server takes
  `/admin/run` from the iPhone only).
- Computer backup: the Mac hides **This phone** and **Export and restore**.
- "This phone" wording: Connection, chat link, sign-in prompt, Diagnostics, "Sign in on this phone", Appearance,
  unknown-phone error.
- Mac update text names the menu items (Check for Updates… / Update available…).
- Delete `FloatingGlass.swift` and `queuedToast` (with its design-library key).
- Mac sheets get `ReportedPendantStore`.

## Proof

Gate cases in `scripts/gates/ios-destinations.test.ts` (no app unit-test target exists, so the `runAsAdmin` guard is
checked in source); `AR1RunOnceTests` and an untouched iPhone admin card before and after; a Mac capture of the
untouched card; Swift and lint gates; hosted static group.

## Not doing

- Merging the two switch write paths, and replacing the Computer page's pairing-code block.
- Restyling the host's setup windows; renames and folder moves that remove no harm.
- Old findings already fixed on main: S1.2, S2.10, S3.1–S3.3, S5.4, P2.2, P2.3.
- The rest of the old findings show no difference a person can see or that can break today.

## Milestones

- [x] Plan review · R00
- [ ] Mac says only what a Mac can do · P01
