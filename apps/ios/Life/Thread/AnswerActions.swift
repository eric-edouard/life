import ContextMarkdown
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// An answer with its quiet Copy and Reply under it, as one block: the thread keeps its own gaps.
struct AnswerWithActions<Answer: View>: View {
    /// The settled entry; nil while Life still writes, so the row waits for the whole answer.
    let entry: ThreadEntry?
    @ViewBuilder let answer: Answer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            answer
            if let entry, let text = entry.answer {
                AnswerActions(entry: entry, text: text)
                    // The room an answer's last line leaves under it, so the gap to his next bubble looks the same.
                    .padding(.bottom, Metrics.Spacing.s)
                    .appears(Motion.fade)
            }
        }
    }
}

extension AnswerPart {
    /// An answer's words as he reads them; a visual gives its text, any other block has its own Copy.
    static func plainText(of answer: String) -> String {
        parts(of: answer).compactMap { part -> String? in
            switch part {
            case .markdown(let text): ContextMarkdown.plainText(text)
            case .block(.visual(let visual)): ContextMarkdown.plainText(visual.fallback)
            case .block: nil
            }
        }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
}

private struct AnswerActions: View {
    let entry: ThreadEntry
    let text: String
    @Environment(\.fillAsk) private var fillAsk
    @State private var isCopied = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            action(isCopied ? .tick : .copy, GlanceCopy.copy) {
                let words = AnswerPart.plainText(of: text)
                UIPasteboard.general.string = words.isEmpty ? text : words
                isCopied = true
            }
            .accessibilityLabel(isCopied ? GlanceCopy.copied : "Copy the answer")
            .identified(AID.answerCopy)
            // Life knows an answer by its entry: one it has not numbered yet can't be named.
            if let fillAsk, entry.entry != nil {
                action(.reply, PhoneCopy.reply) { fillAsk.reply(entry) }
                    .accessibilityLabel("Reply to this answer")
                    .identified(AID.answerReply)
            }
        }
        .motion(Motion.react, value: isCopied)
        .sensoryFeedback(.success, trigger: isCopied) { _, isCopied in isCopied }
        .task(id: isCopied) {
            guard isCopied else { return }
            do {
                try await Task.sleep(for: .seconds(2))
                isCopied = false
            } catch {}
        }
    }

    /// Small to the eye, a full target to the finger: the room around the words takes taps but no height.
    private func action(_ mark: Glyph.Mark, _ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(mark, size: 12)
                Text(title)
            }
            .font(.meta).foregroundStyle(Palette.muted)
            .padding(.vertical, Metrics.Spacing.l).padding(.horizontal, Metrics.Spacing.s)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -Metrics.Spacing.l).padding(.horizontal, -Metrics.Spacing.s)
    }
}
