import LifeUI
import SwiftUI

/// The full preview lays out once. Only the ink of newly heard words changes from frame to frame.
struct DictationPreview: View {
    internal let draft: String
    let words: String
    let isWriting: Bool
    /// Six lines with `.ownerMessage` line spacing match `TextField`'s `1...8` max height (~162 pt) with
    /// zero layout shift when words settle and zero clipped line sliver at the top of the scroll viewport.
    var maximumLines: Int = 6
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
        // Keep the inherited `.ownerMessage` line spacing with zero extra vertical inset so the scroll viewport is
        // an exact integer number of lines — keeping the scrolled-off previous line cleanly above the clip edge.
        ZStack(alignment: .topLeading) {
            Text(verbatim: "M")
            (heard?.text(after: prefix) ?? placeholder).lineLimit(maximumLines)
        }
        .hidden()
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay {
            ScrollView(.vertical) {
                preview
                    .contentTransition(.identity)
                    .lineLimit(nil)
                    .fixedSize(horizontal: false, vertical: true)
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
