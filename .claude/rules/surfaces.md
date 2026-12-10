---
paths:
  - "apps/voice/apps/ios/**"
  - "apps/mac/**"
  - "apps/design/**"
  - "docs/design/**"
  - "apps/server/src/host/report*.ts"
  - "apps/server/src/host/nightly*.ts"
  - "assets/brand/**"
---

# What he sees: product, brand, designs

Start from `.claude/skills/life-design/SKILL.md`; `docs/design/sources-of-truth.md` is the lookup.
When designing, animating, or refining iOS/macOS SwiftUI interfaces (Liquid Glass, springs, transitions, layout patterns), also read their skills in `.claude/skills/`: `apple-motion-feel/SKILL.md`, `liquid-glass/SKILL.md`, `liquid-glass-motion/SKILL.md`, and `swiftui-ui-patterns/SKILL.md`.

- Nightly mail's exception is in the brief; the report implementation is documented in `docs/operations.md`,
  "The nightly report".
- Brand token copies and literals are checked by `scripts/gates/brand.test.ts`; the tokens win over global brand skills.

- The Mac serves designs from the live checkout, fast-forwarded to main every minute. Catalog the dated file and
  give its link: `https://designs.ericedouard.com/#/<path under docs/design>`.
- A published design catalog change reaches an idle phone on its next landed answer or its next coming forward
  (`refreshDesignCatalog`), read beside the thread, never ahead of it; no push carries it.

- Every answer block is its own SwiftUI view drawn with Life's tokens (owner's pick); the app has no A2UI renderer. Swift token discipline is enforced by `scripts/gates/design-system.test.ts`. The legacy `docs/design/system/` HTML mirror is archived for history only.
- The overlay boundary in the brief is enforced by `scripts/gates/thread-covers.test.ts`, at
  `apps/voice/apps/ios/Life/Root/OutsideThread.swift`.
- Every copy-pasteable text block on a card (every `text` need unless `copy: false`, and any draft he has to paste
  himself, tracked in #2856) gets the native `CopyButton` view (round glass button + 2 s "Copied" capsule) by
  default, never a plain uncopyable box (owner's ruling, 9 Dec 2026).
- Use the existing live-proof procedure in the brief for implemented changes; the PR records the actual request,
  log and screenshot comparison, never personal data in the repo.

