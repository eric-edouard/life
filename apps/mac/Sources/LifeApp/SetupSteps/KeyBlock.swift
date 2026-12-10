import SwiftUI

/// The recovery key, shown once (the design's `.key`): mono, spaced, centred on the paper colour.
struct KeyBlock: View {
    let key: String

    var body: some View {
        Text(key)
            .font(Brand.mono(Brand.TextSize.header))
            .tracking(19 * 0.06)
            .frame(maxWidth: .infinity)
            .padding(Brand.Spacing.s18)
            .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
