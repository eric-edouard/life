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

- Nightly mail's exception is in the brief; the report implementation is documented in `docs/operations.md`,
  "The nightly report".
- Brand token copies and literals are checked by `scripts/brand.test.ts`; the tokens win over global brand skills.

- The Mac serves designs from the live checkout, fast-forwarded to main every minute. Catalog the dated file and
  give its link: `https://designs.ericedouard.com/#/<path under docs/design>`.

- The library, CSS caps and shrinking view backlog in the brief are checked by `scripts/design-html.test.ts`;
  shown kinds and scene coverage by `scripts/design-components.test.ts`.
- The overlay boundary in the brief is enforced by `scripts/thread-covers.test.ts`, at
  `apps/lifelog/apps/ios/Lifelog/Root/OutsideThread.swift`.
- Green rows on the Mac's last parity board must not regress: `bun run parity --gate` runs after Swift builds;
  its method is in `docs/handoff/2026-11-27-app-parity.md`.
- Use the existing live-proof procedure in the brief for implemented changes; the PR records the actual request,
  log and screenshot comparison, never personal data in the repo.

Validated thread basics in the live design catalog publish at once, without a PR; refresh the bundled fallback when a Swift building-block PR or release is built.
