import LifeReadState
import LifeUI
import SwiftUI

/// Always-visible local Hey Life readiness card (`read_hey_life_readiness` + phone state, no model).
/// Mounted on the Pendant screen; hidden automatically when `HeyLifeReadinessModel` is `nil` (older hosts).
struct HeyLifeReadinessCard: View {
    let model: HeyLifeReadinessModel

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                Glyph(model.isReady ? .tick : .alert, size: Metrics.Spacing.l)
                    .foregroundStyle(model.isReady ? Palette.ok : Palette.flag)
                    .accessibilityHidden(true)
                Text(model.headline)
                    .font(.bodyStrong)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("heyLife.readiness.headline")
            }

            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(model.rows) { row in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(row.title)
                            .font(.lineStrong)
                            .foregroundStyle(Palette.fg)
                        Text(row.detail)
                            .font(.line)
                            .foregroundStyle(row.isFailing ? Palette.flag : Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("heyLife.readiness.\(row.id.rawValue)")
                }
            }
        }
        .box()
        .accessibilityIdentifier("heyLife.readiness.card")
    }
}
