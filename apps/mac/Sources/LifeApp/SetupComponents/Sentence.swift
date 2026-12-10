import SwiftUI

/// A sentence in a screen (the design's `.say`): what this Mac does, in Life's own voice.
struct Sentence: View {
    let text: Text
    init(_ words: String) { text = Text(words) }
    init(_ text: Text) { self.text = text }

    var body: some View {
        text.font(Brand.sans(Brand.TextSize.body)).lineSpacing(Brand.Spacing.multiline).frame(
            maxWidth: .infinity, alignment: .leading)
    }
}
