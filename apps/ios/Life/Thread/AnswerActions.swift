import ContextMarkdown
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI
import UniformTypeIdentifiers

extension EnvironmentValues {
    /// The settled answer being drawn: a visual in it draws its own Copy, Reply and Share.
    @Entry var settledAnswer: ThreadEntry?
}

/// An answer with its quiet Copy, Reply and Share under it, as one block: the thread keeps its own gaps. An answer with
/// a visual has them under the visual instead, for its picture (`VisualWithActions`).
struct AnswerWithActions<Answer: View>: View {
    /// The settled entry; nil while Life still writes, so the row waits for the whole answer.
    let entry: ThreadEntry?
    /// What the answer shows; one that shows nothing has nothing to copy or reply to.
    let parts: [AnswerPart]
    @ViewBuilder let answer: Answer

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            answer.environment(\.settledAnswer, entry)
            if let entry, !parts.isEmpty, !parts.contains(where: \.isVisual) {
                WordsActions(entry: entry, parts: parts).appears(Motion.fade)
            }
        }
    }
}

/// A visual with Copy, Reply and Share for its picture under it. One that could not be drawn shows its words, so the
/// row is the words'.
struct VisualWithActions: View {
    let state: VisualSlotState
    @State private var camera = VisualCamera()
    @Environment(\.settledAnswer) private var entry
    @Environment(\.fillAsk) private var fillAsk

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            RichVisualView(state: state, camera: camera)
            if let entry, let visual = state.visual {
                if camera.phase == .failed {
                    WordsActions(entry: entry, parts: AnswerPart.parts(of: entry.answer ?? ""))
                } else {
                    pictureActions(entry, name: (visual.title ?? "Life").replacing("/", with: "-"))
                        // Its room is there from the start: nothing moves once the visual is drawn.
                        .opacity(camera.phase == .ready ? 1 : 0)
                        .disabled(camera.phase != .ready)
                        .motion(Motion.standard, value: camera.phase)
                }
            }
        }
    }

    private func pictureActions(_ entry: ThreadEntry, name: String) -> some View {
        let picture = VisualPicture(camera: camera, name: name)
        return ActionRow(
            what: "picture",
            copy: {
                guard let png = await camera.picture()?.pngData() else { return false }
                UIPasteboard.general.setData(png, forPasteboardType: UTType.png.identifier)
                return true
            },
            reply: fillAsk.flatMap { fillAsk in
                entry.entry == nil ? nil : { fillAsk.reply(entry, await attachment(name)) }
            }
        ) { label in
            ShareLink(item: picture, preview: SharePreview(name, image: picture)) { label }
        }
    }

    private func attachment(_ name: String) async -> AskAttachment? {
        guard let picture = await camera.picture() else { return nil }
        return try? await AskAttachment.photo(picture, named: "\(name).jpg")
    }
}

extension AnswerPart {
    var isVisual: Bool { if case .block(.visual) = self { true } else { false } }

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

/// Copy, Reply and Share for an answer's words.
private struct WordsActions: View {
    let entry: ThreadEntry
    let parts: [AnswerPart]
    @Environment(\.fillAsk) private var fillAsk

    var body: some View {
        let words = parts.contains(where: \.hasWords) ? AnswerPart.plainText(of: parts) : nil
        ActionRow(
            what: "answer",
            copy: words.map { words in
                {
                    UIPasteboard.general.string = words
                    return true
                }
            },
            // Life knows an answer by its entry: one it has not numbered yet can't be named.
            reply: fillAsk.flatMap { fillAsk in entry.entry == nil ? nil : { fillAsk.reply(entry, nil) } }
        ) { label in
            if let words { ShareLink(item: words) { label } }
        }
    }
}

/// The three quiet marks: Copy ticks in place, Reply opens the field's bar, Share the system's sheet.
private struct ActionRow<Share: View>: View {
    /// What they act on, as VoiceOver says it.
    let what: String
    /// True once it is on the pasteboard.
    let copy: (() async -> Bool)?
    let reply: (() async -> Void)?
    @ViewBuilder let share: (ActionMark) -> Share
    @State private var isCopied = false
    @State private var isBusy = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            if let copy {
                Button {
                    run { isCopied = await copy() }
                } label: {
                    ActionMark(mark: isCopied ? .tick : .copy)
                }
                .modifier(QuietMark())
                .accessibilityLabel(isCopied ? GlanceCopy.copied : "Copy the \(what)")
                .identified(AID.answerCopy)
            }
            if let reply {
                Button {
                    run(reply)
                } label: {
                    ActionMark(mark: .reply)
                }
                .modifier(QuietMark())
                .accessibilityLabel("Reply to this \(what)")
                .identified(AID.answerReply)
            }
            share(ActionMark(mark: .share))
                .modifier(QuietMark())
                .accessibilityLabel("Share the \(what)")
                .identified(AID.answerShare)
        }
        // The room an answer's last line leaves under it, so the gap to his next bubble looks the same.
        .padding(.bottom, Metrics.Spacing.s)
        .motion(Motion.react, value: isCopied)
        .haptic(.success, trigger: isCopied) { _, isCopied in isCopied }
        .task(id: isCopied) {
            await clearCopied()
        }
    }

    /// One at a time: a second tap while a picture is made does nothing.
    private func run(_ act: @escaping () async -> Void) {
        guard !isBusy else { return }
        isBusy = true
        Task {
            await act()
            isBusy = false
        }
    }

    private func clearCopied() async {
        guard isCopied else { return }
        do {
            try await Task.sleep(for: .seconds(2))
            isCopied = false
        } catch {}
    }
}

/// Small to the eye, a full target to the finger: the room around the mark takes taps but no height. Most of it is
/// below, so it never covers the end of the answer; sideways it stops halfway to the next mark.
private struct ActionMark: View {
    let mark: Glyph.Mark
    static let room = EdgeInsets(
        top: Metrics.Spacing.s, leading: Metrics.Spacing.compact, bottom: Metrics.Spacing.xl,
        trailing: Metrics.Spacing.compact)

    var body: some View {
        Glyph(mark)
            .foregroundStyle(Palette.muted)
            .padding(Self.room)
            .contentShape(.rect)
    }
}

private struct QuietMark: ViewModifier {
    func body(content: Content) -> some View {
        content
            .buttonStyle(.plain)
            .padding(.top, -ActionMark.room.top).padding(.bottom, -ActionMark.room.bottom)
            .padding(.horizontal, -ActionMark.room.leading)
    }
}
