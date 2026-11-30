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
- Parity is manual (`bun run parity`), never a gate; see `docs/handoff/2026-11-27-app-parity.md`.
- Library input names and named states are checked against Swift by `scripts/design-props.test.ts`.
- Use the existing live-proof procedure in the brief for implemented changes; the PR records the actual request,
  log and screenshot comparison, never personal data in the repo.
