import SwiftUI

/// A step's line under its question (the design's `.lead`), never wider than a sentence reads well.
struct Lead: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(words)
            .font(Brand.sans(Brand.TextSize.body))
            .foregroundStyle(Brand.muted)
            .lineSpacing(Brand.Spacing.multiline)
            .frame(maxWidth: Brand.Size.readingWidth, alignment: .leading)
            .padding(.top, Brand.Spacing.leadLift)
    }
}
