import LifeUI
import SwiftUI

/// The full preview lays out once. Only the ink of newly heard words changes from frame to frame.
struct DictationPreview: View {
    private static let maximumLines: Int = 8

    internal let draft: String
    let words: String
    let isWriting: Bool

    @State private var heard: HeardWords?

    private var prefix: Text { Text(verbatim: draft.isEmpty ? "" : draft + "\n") }

    private var placeholder: Text {
        let prompt = Text(isWriting ? PhoneCopy.writing : "Listening…").foregroundStyle(Palette.muted)
        return Text("\(prefix)\(prompt)")
    }

    var body: some View {
        // Reserve two real lines (including their leading), then grow like the editable field.
        // Only the hidden measuring text has a line cap. The scroll view keeps every word.
        ZStack(alignment: .topLeading) {
            Text(verbatim: "M\nM")
            (heard?.text(after: prefix) ?? placeholder).lineLimit(Self.maximumLines)
        }
        .hidden()
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay {
            ScrollView(.vertical) {
                preview
                    .contentTransition(.identity)
                    .lineLimit(nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .defaultScrollAnchor(.bottom)
            .defaultScrollAnchor(.top, for: .alignment)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
        }
        .onChange(of: words, initial: true) { _, current in
            // Stop clears the partial just before the editor returns. Keep the last reading until then.
            guard !current.isEmpty else { return }
            let next = HeardWords(previous: heard, current: current)
            Motion.animate { heard = next }
        }
    }

    @ViewBuilder private var preview: some View {
        if let heard {
            HeardWordsText(heard, after: prefix, isAnimated: !isWriting && !words.isEmpty)
        } else {
            placeholder
        }
    }
}
