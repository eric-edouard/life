import LifeUI
import SwiftUI

/// The full preview lays out once. Only the ink of newly heard words changes from frame to frame.
struct DictationPreview: View {
    private static let maximumLines: Int = 8

    internal let draft: String
    let words: String
    let isWriting: Bool
    var placeholderText: String? = nil

    @State private var heard: HeardWords?

    private var prefix: Text { Text(verbatim: draft.isEmpty ? "" : draft + "\n") }

    private var placeholder: Text {
        let prompt = Text(placeholderText ?? (isWriting ? PhoneCopy.writing : "Listening…")).foregroundStyle(
            Palette.muted)
        return Text("\(prefix)\(prompt)")
    }

    var body: some View {
        // Reserve one line like the focused field so "Listening…" sits at the same spot; grow naturally up to max.
        // Only the hidden measuring text has a line cap. The scroll view keeps every word.
        ZStack(alignment: .topLeading) {
            Text(verbatim: "M")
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
            .scrollEdgeEffectStyle(.soft, for: .vertical)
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
