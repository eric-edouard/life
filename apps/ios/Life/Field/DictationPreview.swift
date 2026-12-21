import LifeUI
import SwiftUI

/// The full preview lays out once. Only the ink of newly heard words changes from frame to frame.
struct DictationPreview: View {
    private static let maximumLines: Int = 8

    internal let draft: String
    let words: String
    var tentative: String = ""
    let isWriting: Bool

    @State private var heard: HeardWords?

    private var prefix: Text { Text(verbatim: draft.isEmpty ? "" : draft + "\n") }

    private var liveTail: Text {
        guard !isWriting, !tentative.isEmpty else { return Text(verbatim: "") }
        let lead = words.isEmpty ? "" : " "
        return Text(verbatim: lead + tentative).foregroundStyle(Palette.muted)
    }

    private var placeholder: Text {
        let prompt = Text(isWriting ? PhoneCopy.writing : "Listening…").foregroundStyle(Palette.muted)
        return Text("\(prefix)\(prompt)")
    }

    private var measured: Text {
        if let heard {
            heard.text(after: prefix, suffix: liveTail)
        } else if !isWriting, !tentative.isEmpty {
            Text("\(prefix)\(liveTail)")
        } else {
            placeholder
        }
    }

    var body: some View {
        // Reserve two real lines (including their leading), then grow like the editable field.
        // Only the hidden measuring text has a line cap. The scroll view keeps every word.
        ZStack(alignment: .topLeading) {
            Text(verbatim: "M\nM")
            measured.lineLimit(Self.maximumLines)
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
            heard = HeardWords(previous: heard, current: current)
        }
    }

    @ViewBuilder private var preview: some View {
        if let heard {
            HeardWordsText(heard, after: prefix, suffix: liveTail, isAnimated: !isWriting && !words.isEmpty)
        } else if !isWriting, !tentative.isEmpty {
            Text("\(prefix)\(liveTail)")
        } else {
            placeholder
        }
    }
}
