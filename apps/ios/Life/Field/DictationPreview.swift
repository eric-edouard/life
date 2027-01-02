import LifeUI
import SwiftUI

/// The full preview lays out once. Only the ink of newly heard words changes from frame to frame.
struct DictationPreview: View {
    /// Small breathing room inside the clipped scroll viewport so ascenders (accented capitals) and descenders
    /// never clip against the top or bottom scroll edges.
    private static let verticalInset: CGFloat = 2

    internal let draft: String
    let words: String
    let isWriting: Bool
    var maximumLines: Int = 8
    var placeholderText: String? = nil

    @State private var heard: HeardWords?

    /// Matches `DictatedText.inserting` (a single space when `draft` doesn't already end in whitespace) so
    /// the layout never shifts when the final words land.
    private var prefix: Text {
        guard !draft.isEmpty else { return Text(verbatim: "") }
        return Text(verbatim: draft.last?.isWhitespace == true ? draft : draft + " ")
    }

    private var placeholder: Text {
        let prompt = Text(placeholderText ?? (isWriting ? PhoneCopy.writing : "Listening…")).foregroundStyle(
            Palette.muted)
        return Text("\(prefix)\(prompt)")
    }

    var body: some View {
        // Reserve one line like the focused field so "Listening…" sits at the same spot; grow naturally up to max,
        // and shrink to fit whenever `ComposerLayout` caps available height (landscape, large Dynamic Type).
        // Match `TextField` (`UITextView`) line spacing (`0`) so live words and typed words share identical height.
        ZStack(alignment: .topLeading) {
            Text(verbatim: "M")
            (heard?.text(after: prefix) ?? placeholder).lineLimit(maximumLines)
        }
        .lineSpacing(0)
        .padding(.vertical, Self.verticalInset)
        .hidden()
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay {
            ScrollView(.vertical) {
                preview
                    .lineSpacing(0)
                    .contentTransition(.identity)
                    .lineLimit(nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, Self.verticalInset)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityIdentifier("dictation-preview")
            .defaultScrollAnchor(.bottom)
            .defaultScrollAnchor(.top, for: .alignment)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
            .scrollClipDisabled(false)
            .clipped()
        }
        .onChange(of: words, initial: true) { old, current in
            // Stop clears the partial just before the editor returns. Keep the last reading until then.
            guard !current.isEmpty else { return }
            let next = HeardWords(previous: heard, current: current)
            if old == current {
                heard = next
            } else {
                Motion.animate(Motion.keyboard) { heard = next }
            }
        }
    }

    @ViewBuilder private var preview: some View {
        if let heard {
            HeardWordsText(heard, after: prefix, isAnimated: !isWriting && !words.isEmpty)
        } else if isWriting, placeholderText == nil {
            // Nothing heard live: the wait moves as the thread's thinking line does, on the line it already holds.
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if !draft.isEmpty { Text(verbatim: draft) }
                ShimmerText(text: Text(PhoneCopy.writing), duration: Motion.askShimmer)
            }
        } else {
            placeholder
        }
    }
}
