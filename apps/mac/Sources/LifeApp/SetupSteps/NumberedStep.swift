import SwiftUI

/// A numbered line of the phone step (the design's `.num`): its number in a small circle, and what to do.
struct NumberedStep: View {
    let n: Int
    let words: String

    var body: some View {
        HStack(spacing: Brand.Spacing.s10) {
            Text("\(n)")
                .font(Brand.sans(Brand.FontSize.s12, Brand.Weight.s650))
                .foregroundStyle(Brand.fg)
                .frame(width: Brand.Size.s22, height: Brand.Size.s22)
                .background(Brand.glass, in: Circle())
            Text(words).font(Brand.sans(Brand.TextSize.line)).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Brand.muted)
    }
}
