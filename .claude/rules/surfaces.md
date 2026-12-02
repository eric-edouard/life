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
When designing, animating, or refining iOS/macOS SwiftUI interfaces (Liquid Glass, springs, transitions, layout patterns), also read the scoped skills in `apps/voice/apps/ios/.skills/`: `apple-motion-feel/SKILL.md`, `liquid-glass/SKILL.md`, `liquid-glass-motion/SKILL.md`, and `swiftui-ui-patterns/SKILL.md`.

- Nightly mail's exception is in the brief; the report implementation is documented in `docs/operations.md`,
  "The nightly report".
- Brand token copies and literals are checked by `scripts/brand.test.ts`; the tokens win over global brand skills.

- The Mac serves designs from the live checkout, fast-forwarded to main every minute. Catalog the dated file and
  give its link: `https://designs.ericedouard.com/#/<path under docs/design>`.

- The canonical A2UI v1.0 catalog (`life-catalog.json` — semantic tokens only, no raw sizes/colors, no draft/send surface, 100% Swift parity) is enforced by `apps/server/src/records/design-catalog.test.ts`, and Swift token discipline by `scripts/design-system.test.ts`. The legacy `docs/design/system/` HTML mirror is archived for history only.
- The overlay boundary in the brief is enforced by `scripts/thread-covers.test.ts`, at
  `apps/voice/apps/ios/Life/Root/OutsideThread.swift`.
- Use the existing live-proof procedure in the brief for implemented changes; the PR records the actual request,
  log and screenshot comparison, never personal data in the repo.

Validated designs in the live design catalog publish at once, without a PR (`life design publish`); refresh the bundled
fallback (`Kit/Sources/LifeConnector/Resources/design-catalog.json`) when a Swift building-block PR or a release is built.
A screen names a catalog component and hands it its data (`DesignSystem/Blocks/CatalogComponent.swift`); its look is that
component's tree, never a number in the view.
