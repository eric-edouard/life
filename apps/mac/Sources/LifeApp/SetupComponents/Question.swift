import SwiftUI

/// A step's question (the design's `h2.q`): 26, 650, its tracking pulled in.
struct Question: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(words).font(Brand.sans(Brand.TextSize.profile, Brand.Weight.bold)).tracking(Brand.Size.questionTracking)
            .padding(
                .top, Brand.Spacing.compact)
    }
}
