---
paths:
  - "apps/lifelog/apps/ios/**"
  - "apps/mac/**"
  - "apps/design/**"
  - "docs/design/**"
  - "apps/server/src/host/report*.ts"
  - "apps/server/src/host/nightly*.ts"
  - "assets/brand/**"
---

# What he sees: product, brand, designs

Start from `.claude/skills/life-design/SKILL.md`; `docs/design/sources-of-truth.md` is the lookup.

- Nightly mail shows every row, never "+N more"; no ending check (16 Nov decision; `docs/operations.md`, "The nightly report").
- Life's brand wins over any global skill: change `assets/brand/tokens.css` first, copy to surfaces that cannot read it;
  `scripts/brand.test.ts` checks.

- Designs live only in dated files under `docs/design/`, cataloged in `docs/design/README.md` (27 Nov decision).
  Give the designs app link `https://designs.ericedouard.com/#/<path under docs/design>`; the Mac serves its live
  checkout, fast-forwarded to main every minute. Never publish another copy.

- A new app view needs a matching library component first; mirror its Swift folder/file/type and export it;
  planned components belong in `newComponents`; legacy `not-designed-yet.json` only shrinks.
  New design pages compose, not restyle; follow the brief's layout-only CSS caps (`scripts/design-html.test.ts`).

- Only `Root/OutsideThread.swift`'s named cases may cover the thread; new cases need his yes
  (`scripts/thread-covers.test.ts`).
- Green rows on the Mac's last parity board must not regress (`bun run parity --gate`, after Swift builds;
  `docs/handoff/2026-11-27-app-parity.md`).
- Done means ran live (26 Nov decision): real ask through the main session, no `block.miss` or `block.trim`, its blocks
  drawn, screenshot compared element by element with the latest picked design for that scope. The PR says what ran
  and links screenshots; shared designs/screenshots use only made-up data.
