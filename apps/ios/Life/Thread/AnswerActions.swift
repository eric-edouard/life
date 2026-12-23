import ContextMarkdown
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// An answer with its quiet Copy and Reply under it, as one block: the thread keeps its own gaps.
struct AnswerWithActions<Answer: View>: View {
    /// The settled entry; nil while Life still writes, so the row waits for the whole answer.
    let entry: ThreadEntry?
    /// What the answer shows; one that shows nothing has nothing to copy or reply to.
    let parts: [AnswerPart]
    @ViewBuilder let answer: Answer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            answer
            if let entry, !parts.isEmpty {
                AnswerActions(entry: entry, parts: parts)
                    // The room an answer's last line leaves under it, so the gap to his next bubble looks the same.
                    .padding(.bottom, Metrics.Spacing.s)
                    .appears(Motion.fade)
            }
        }
    }
}

extension AnswerPart {
    /// Whether an answer has words of its own; a block other than a visual has its own Copy.
    var hasWords: Bool {
        switch self {
        case .markdown: true
        case .block(.visual(let visual)): !visual.fallback.isEmpty
        case .block: false
        }
    }

    /// An answer's words as he reads them; a visual gives its text.
    static func plainText(of parts: [AnswerPart]) -> String {
        parts.compactMap { part -> String? in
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
    let parts: [AnswerPart]
    @Environment(\.fillAsk) private var fillAsk
    @State private var isCopied = false

    private static let room = EdgeInsets(
        top: Metrics.Spacing.s, leading: Metrics.Spacing.s, bottom: Metrics.Spacing.xl, trailing: Metrics.Spacing.s)

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            if parts.contains(where: \.hasWords) {
                action(isCopied ? .tick : .copy, GlanceCopy.copy) {
                    UIPasteboard.general.string = AnswerPart.plainText(of: parts)
                    isCopied = true
                }
                .accessibilityLabel(isCopied ? GlanceCopy.copied : "Copy the answer")
                .identified(AID.answerCopy)
            }
            // Life knows an answer by its entry: one it has not numbered yet can't be named.
            if let fillAsk, entry.entry != nil {
                action(.reply, PhoneCopy.reply) { fillAsk.reply(entry) }
                    .accessibilityLabel("Reply to this answer")
                    .identified(AID.answerReply)
            }
        }
        .motion(Motion.react, value: isCopied)
        .haptic(.success, trigger: isCopied) { _, isCopied in isCopied }
        .task(id: isCopied) {
            await clearCopied()
        }
    }

    private func clearCopied() async {
        guard isCopied else { return }
        do {
            try await Task.sleep(for: .seconds(2))
            isCopied = false
        } catch {}
    }

    /// Small to the eye, a full target to the finger: the room around the words takes taps but no height. Most of it is
    /// below, so it never covers the end of the answer.
    private func action(_ mark: Glyph.Mark, _ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(mark, size: 12)
                Text(title)
            }
            .font(.meta).foregroundStyle(Palette.muted)
            .padding(Self.room)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.top, -Self.room.top).padding(.bottom, -Self.room.bottom)
        .padding(.horizontal, -Self.room.leading)
    }
}
