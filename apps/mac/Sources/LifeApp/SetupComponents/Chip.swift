import SwiftUI

/// A small action (the design's `.chip`): one step taken back, or the fix a failure offers.
struct Chip: View {
    let words: String
    var small = false
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words)
                .font(Brand.sans(small ? 12.5 : 13.5, Brand.Weight.s600))
                .foregroundStyle(Brand.fg)
                .padding(.horizontal, small ? 12 : 14)
                .frame(height: small ? 28 : 34)
                .background(Brand.tint, in: Brand.pill)
        }
        .buttonStyle(.plain)
    }
}
