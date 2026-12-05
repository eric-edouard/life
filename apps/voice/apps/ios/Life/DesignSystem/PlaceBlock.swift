import SwiftUI

/// A place as a wide tile: a pin, its name over its address, "Maps" on the right; a tap opens Maps.
struct PlaceBlock: View {
    let name: String
    let address: String
    var tap: () -> Void = {}

    var body: some View {
        Button(action: tap) {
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
                Text("Maps").font(.meta).foregroundStyle(Palette.faint)
            }
            .foregroundStyle(Palette.fg)
            .padding(.vertical, Metrics.Spacing.m)
            .padding(.horizontal, Metrics.Spacing.l)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}
