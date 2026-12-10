import SwiftUI

/// The recovery key, shown once (the design's `.key`): mono, spaced, centred on the paper colour.
struct KeyBlock: View {
    let key: String

    var body: some View {
        Text(key)
            .font(Brand.mono(Brand.TextSize.header))
            .tracking(Brand.keyTracking)
            .frame(maxWidth: .infinity)
            .padding(Brand.Spacing.section)
            .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
