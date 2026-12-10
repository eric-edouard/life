import SwiftUI

/// A small action (the design's `.chip`): one step taken back, or the fix a failure offers.
struct Chip: View {
    let words: String
    var small = false
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words)
                .font(Brand.sans(small ? Brand.FontSize.s12_5 : Brand.TextSize.line, Brand.Weight.s600))
                .foregroundStyle(Brand.fg)
                .padding(.horizontal, small ? Brand.Spacing.s12 : Brand.Spacing.s14)
                .frame(height: small ? Brand.Size.s28 : Brand.Size.s34)
                .background(Brand.tint, in: Brand.pill)
        }
        .buttonStyle(.plain)
    }
}
