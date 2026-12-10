import SwiftUI

/// A privacy line (the design's `.priv`): the lock, then the one sentence about what leaves this Mac, or never does.
struct PrivacyLine: View {
    let words: String
    /// The lock, or what the line is about (an eye for what anyone sees).
    var symbol = "lock.fill"
    init(_ words: String, symbol: String = "lock.fill") {
        self.words = words
        self.symbol = symbol
    }

    var body: some View {
        HStack(alignment: .top, spacing: Brand.Spacing.s6) {
            Image(systemName: symbol).font(Brand.system(size: Brand.FontSize.s10)).padding(.top, Brand.Spacing.s2)
            Text(words).font(Brand.sans(Brand.FontSize.s12_5)).lineSpacing(Brand.Spacing.s2)
        }
        .foregroundStyle(Brand.muted)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
