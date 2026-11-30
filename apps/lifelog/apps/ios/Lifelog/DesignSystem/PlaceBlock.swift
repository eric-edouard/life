import SwiftUI

/// A place as a wide tile: its name and address, "Maps" on the right (v3's `.a-place`); tapping it opens Maps.
struct PlaceBlock: View {
    let name: String
    let address: String

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(name).font(.rowTitle)
                Text(address).font(.line).foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text("Maps").font(.lineStrong).foregroundStyle(Palette.muted)
        }
        .padding(.vertical, Metrics.Spacing.m + 2).padding(.horizontal, Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
