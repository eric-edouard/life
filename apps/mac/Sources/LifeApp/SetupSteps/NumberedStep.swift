import SwiftUI

/// A numbered line of the pairing step (the design's `.num`): its number in a small circle, and what to do.
struct NumberedStep: View {
    let n: Int
    let words: String

    var body: some View {
        HStack(spacing: Brand.Spacing.row) {
            Text("\(n)")
                .font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold))
                .foregroundStyle(Brand.fg)
                .frame(width: Brand.Size.numberBadge, height: Brand.Size.numberBadge)
                .background(Brand.glass, in: Circle())
            Text(words).font(Brand.sans(Brand.TextSize.line)).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Brand.muted)
    }
}
