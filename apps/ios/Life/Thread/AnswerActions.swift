import ContextMarkdown
import LifeThreadState
import LifeUI
import LifeWire
import Sharing
import SwiftUI
import UniformTypeIdentifiers

extension EnvironmentValues {
    /// Set in an answer whose visuals draw their own Copy, Reply and Share.
    @Entry var visualActions: VisualActions?
}

/// What a visual's row acts for: its room is kept while Life still writes, its marks wait for the settled entry.
struct VisualActions {
    let entry: ThreadEntry?
}

/// How many of an answer's visuals could not be drawn and show their words instead.
private struct FailedVisuals: PreferenceKey {
    static let defaultValue = 0
    static func reduce(value: inout Int, nextValue: () -> Int) { value += nextValue() }
}

extension Toast {
    static func noPicture(_ error: any Error) -> Toast {
        Toast(
            mark: .alert, title: "Couldn’t make the picture",
            detail: error.isOutOfSpace ? PhoneCopy.phoneIsFull : nil)
    }
}

/// An answer with its quiet Copy, Reply and Share under it, as one block: the thread keeps its own gaps. An answer with
/// a visual has them under the visual instead, for its picture (`VisualWithActions`); one with none that could be drawn is
/// all words again, so the row is here, once.
struct AnswerWithActions<Answer: View>: View {
    let entry: ThreadEntry
    /// While Life still writes, the row waits for the whole answer.
    var isSettled = true
    /// Keeps the row's room before the answer settles: his next message stands under these words, and must not move.
    var keepsRoom = false
    /// What the answer shows; one that shows nothing has nothing to copy or reply to.
    let parts: [AnswerPart]
    @ViewBuilder let answer: Answer
    @State private var failedVisuals = 0

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            answer
                .environment(\.visualActions, VisualActions(entry: isSettled ? entry : nil))
                .onPreferenceChange(FailedVisuals.self) { failedVisuals = $0 }
            if isSettled || keepsRoom, !parts.isEmpty, failedVisuals >= parts.count(where: \.isVisual) {
                WordsActions(entry: entry, parts: parts)
                    .opacity(isSettled ? 1 : 0)
                    .disabled(!isSettled)
                    .accessibilityHidden(!isSettled)
                    .motion(Motion.standard, value: isSettled)
                    .appears(Motion.fade)
            }
        }
    }
}

/// A visual with Copy, Reply and Share for its picture under it. One that could not be drawn shows its words and has none.
struct VisualWithActions: View {
    let state: VisualSlotState
    @State private var camera = VisualCamera()
    @Environment(\.visualActions) private var actions
    @Environment(\.fillAsk) private var fillAsk
    @Environment(Toasts.self) private var toasts: Toasts?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            RichVisualView(state: state, camera: camera)
            if let actions, camera.phase != .failed {
                let isReady = camera.phase == .ready && actions.entry != nil
                pictureActions(actions.entry, name: (state.visual?.title ?? "Life").replacing("/", with: "-"))
                    // Its room is there from the start: nothing moves once the visual is drawn or the answer settles.
                    .opacity(isReady ? 1 : 0)
                    .disabled(!isReady)
                    .accessibilityHidden(!isReady)
                    .motion(Motion.standard, value: isReady)
            }
        }
        .preference(key: FailedVisuals.self, value: camera.phase == .failed ? 1 : 0)
    }

    private func pictureActions(_ entry: ThreadEntry?, name: String) -> some View {
        let picture = VisualPicture(camera: camera, name: name)
        return ActionRow(
            what: "picture",
            copy: {
                do {
                    UIPasteboard.general.setData(try await camera.png(), forPasteboardType: UTType.png.identifier)
                    return true
                } catch {
                    toasts?.post(.noPicture(error), about: .notice("visualPicture"), stay: .seconds(5))
                    return false
                }
            },
            reply: fillAsk.flatMap { fillAsk in
                guard let entry, entry.entry != nil else { return nil }
                return {
                    await fillAsk.reply(entry) {
                        try await AskAttachment.photo(try await camera.picture(), named: "\(name).jpg")
                    }
                }
            }
        ) { label in
            ShareLink(item: picture, preview: SharePreview(name, image: picture)) { label }
        }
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

    private static let plainTextCache: NSCache<NSString, NSString> = {
        let cache = NSCache<NSString, NSString>()
        cache.countLimit = 400
        return cache
    }()

    /// An answer's words as he reads them; a visual gives its text. Cached per markdown passage to avoid repeated
    /// synchronous parsing on the main thread.
    static func plainText(of parts: [AnswerPart]) -> String { plainText(of: parts, reading: cachedPlainText) }

    /// The same, off the main thread, for a reader with a cache of its own.
    nonisolated static func plainText(of parts: [AnswerPart], reading: (String) -> String) -> String {
        parts.compactMap { part -> String? in
            switch part {
            case .markdown(let text): reading(text)
            case .block(.visual(let visual)): reading(visual.fallback)
            case .block(.files(let files)): files.map(\.name).joined(separator: "\n")
            case .block: nil
            }
        }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    private static func cachedPlainText(_ text: String) -> String {
        guard !text.isEmpty else { return "" }
        let key = text as NSString
        if let hit = plainTextCache.object(forKey: key) { return hit as String }
        let plain = ContextMarkdown.plainText(text)
        plainTextCache.setObject(plain as NSString, forKey: key)
        return plain
    }
}

/// Defers `AnswerPart.plainText(of:)` until the user actually taps Share, keeping `WordsActions.body` free of
/// synchronous Markdown parsing while scrolling through history.
private struct ShareableAnswer: Transferable, Sendable {
    let parts: [AnswerPart]

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .plainText) { item in
            let text = await MainActor.run { AnswerPart.plainText(of: item.parts) }
            return Data(text.utf8)
        }
    }
}

/// Copy, Reply and Share for an answer's words.
private struct WordsActions: View {
    let entry: ThreadEntry
    let parts: [AnswerPart]
    @Environment(\.fillAsk) private var fillAsk

    var body: some View {
        let hasWords = parts.contains(where: \.hasWords)
        ActionRow(
            what: "answer",
            copy: hasWords
                ? {
                    UIPasteboard.general.string = AnswerPart.plainText(of: parts)
                    return true
                }
                : nil,
            // Life knows an answer by its entry: one it has not numbered yet can't be named.
            reply: fillAsk.flatMap { fillAsk in entry.entry == nil ? nil : { await fillAsk.reply(entry, nil) } }
        ) { label in
            if hasWords {
                ShareLink(item: ShareableAnswer(parts: parts), preview: SharePreview("Answer")) { label }
            }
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

    /// One at a time: a second tap while a picture is made does nothing. It begins within the tap, so what it reads then
    /// (which computer is paired) is what he tapped on.
    private func run(_ act: @escaping () async -> Void) {
        guard !isBusy else { return }
        isBusy = true
        Task.immediate {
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
        Glyph(mark, size: 15)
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
