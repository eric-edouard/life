import LifeAppCore
import SwiftUI

/// The address's block (the design's `.plate`): the tile colour, the panel's radius, its two rows 14 apart.
struct Plate<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s14) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Brand.Spacing.s26)
            .padding(.bottom, Brand.Spacing.s22)
            .padding(.horizontal, Brand.Spacing.s24)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.panel))
            .padding(.top, Brand.Spacing.s10)
    }
}
