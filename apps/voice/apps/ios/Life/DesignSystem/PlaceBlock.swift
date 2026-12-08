import LifeUI
import SwiftUI

/// A place as a wide tile: a pin, its name over its address, then a quiet chip for each maps app it opens in (Apple
/// Maps, Google Maps: whichever the phone has, both when it has both).
struct PlaceBlock: View {
    struct Open: Identifiable {
        var id: String { name }
        let name: String
        /// The app's mark in the asset catalogue.
        var mark: String?
        let run: () -> Void
    }

    let name: String
    let address: String
    var opens: [Open] = []

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.pin)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(Palette.tint, in: .circle)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(name).font(.rowTitle)
                    Text(address).font(.line).foregroundStyle(Palette.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !opens.isEmpty {
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(opens) { open in QuietChip(open.name, mark: open.mark, action: open.run) }
                }
                .padding(.leading, Metrics.disc + Metrics.Spacing.m)
            }
        }
        .foregroundStyle(Palette.fg)
        .padding(.vertical, Metrics.Spacing.m)
        .padding(.horizontal, Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
