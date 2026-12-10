import LifeAppCore
import SwiftUI

/// The address's block (the design's `.plate`): the tile colour, the panel's radius, its two rows 14 apart.
struct Plate<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.iconText) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Brand.Spacing.panelTop)
            .padding(.bottom, Brand.Spacing.panelBottom)
            .padding(.horizontal, Brand.Spacing.xl)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.panel))
            .padding(.top, Brand.Spacing.row)
    }
}
