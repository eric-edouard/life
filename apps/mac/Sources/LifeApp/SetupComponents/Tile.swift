import SwiftUI

/// A block in a screen (the design's `.tile`): the tile colour, 18, its lines 10 apart.
struct Tile<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.row) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, Brand.Spacing.iconText)
            .padding(.horizontal, Brand.Spacing.l)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
