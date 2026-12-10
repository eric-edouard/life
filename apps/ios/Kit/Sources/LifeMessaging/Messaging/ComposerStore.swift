import LifeWire
import Foundation
import Observation

/// What each chat page's composer holds, by chat, for the session: his half-typed words, the bubble rows going, the
/// attachments and their uploads, the message he replies to or edits, and the newest message he had seen. The only
/// copy: a chat's field, `MessagingStore` and RootView read it, so a chat's words survive tabs, other chats, sheets and
/// the page being popped. A slot is dropped once empty, and all of them on a pairing change. Generic over the
/// attachment so Kit never sees UIKit (the app's is `AskAttachment`). Life's own field keeps its own state.
@MainActor @Observable
public final class ComposerStore<Attachment: Equatable> {
    private var slots: [ChatPageTarget: Slot] = [:]

    @ObservationIgnored private var translations: [ChatPageTarget: Task<TranslationIssue?, Never>] = [:]
    @ObservationIgnored private var rewordings: [ChatPageTarget: Task<MCPError?, Never>] = [:]
    private let sleep: @Sendable (Duration) async throws -> Void
    public private(set) var rewording: Set<ChatPageTarget> = []
    public enum TranslationIssue: Equatable, Sendable { case missing(from: String, to: String) }

    public init(sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.sleep = sleep
    }

    /// One translation per composer, superseded by its next words or pairing. The platform translator is injected.
    public func translate(
        in chat: ChatPageTarget, into language: String, his: String,
        using translate: @escaping @MainActor (String, String, String) async throws -> String
    ) async -> TranslationIssue? {
        translations[chat]?.cancel()
        let work = Task { [self] () -> TranslationIssue? in
            do { try await sleep(.milliseconds(350)) } catch { return nil }
            for bubble in self[chat].bubbles where !bubble.words.isEmpty {
                guard !Task.isCancelled else { return nil }
                let source = ChatLanguage.detect(bubble.words)
                let from: String
                let to: String
                let text: String
                let isBack: Bool
                if bubble.translatedFrom != bubble.words, let source, ChatLanguage.isSame(source, language) {
                    update(bubble, in: chat) {
                        $0.translated = bubble.words; $0.translatedFrom = bubble.words; $0.isReworded = false
                    }
                    continue
                } else if bubble.translatedFrom != bubble.words {
                    (from, to, text, isBack) = (source ?? his, language, bubble.words, false)
                } else if bubble.isReworded, bubble.backTranslation == nil, let translated = bubble.translated {
                    (from, to, text, isBack) = (language, his, translated, true)
                } else {
                    continue
                }
                do {
                    let made = try await translate(text, from, to)
                    guard !Task.isCancelled else { return nil }
                    update(bubble, in: chat) {
                        if isBack {
                            $0.backTranslation = made
                        } else {
                            $0.translated = made; $0.translatedFrom = bubble.words; $0.isReworded = false
                        }
                    }
                } catch { return Task.isCancelled ? nil : .missing(from: from, to: to) }
            }
            return nil
        }
        translations[chat] = work
        let issue = await withTaskCancellationHandler(
            operation: {
                await work.value
            }, onCancel: work.cancel)
        if translations[chat] == work { translations[chat] = nil }
        return issue
    }

    /// Better wording shares the composer's lifetime and never writes over words changed during the request.
    public func betterWording(
        in chat: ChatPageTarget,
        using reword: @escaping @MainActor (String) async -> Result<String, MCPError>
    ) async -> MCPError? {
        guard !rewording.contains(chat) else { return nil }
        rewording.insert(chat)
        let work = Task { [self] () -> MCPError? in
            for bubble in self[chat].bubbles where !bubble.words.isEmpty {
                let result = await reword(bubble.words)
                guard !Task.isCancelled else { return nil }
                switch result {
                case .success(let better):
                    update(bubble, in: chat) {
                        $0.translated = better; $0.translatedFrom = bubble.words; $0.isReworded = true;
                        $0.backTranslation = nil
                    }
                case .failure(let error): return error
                }
            }
            return nil
        }
        rewordings[chat] = work
        let error = await work.value
        if rewordings[chat] == work { rewordings[chat] = nil; rewording.remove(chat) }
        return error
    }

    private func update(_ bubble: ComposerBubble, in chat: ChatPageTarget, _ change: (inout ComposerBubble) -> Void) {
        guard let i = self[chat].bubbles.firstIndex(where: { $0.words == bubble.words }) else { return }
        change(&self[chat].bubbles[i])
    }

    /// One chat's composer.
    public struct Slot: Equatable {
        /// The bubbles he sends, in order: the rows above the field (a suggestion's, a draft's), then the field's own
        /// words, the last.
        public var bubbles: [ComposerBubble] = []
        /// Each carries its own upload's state (going, sent, failed).
        public var attachments: [Attachment] = []
        public var target: Target?
        /// The newest message on the page when the words entered the field (his first keystroke, a suggestion's
        /// `forMessage`), so a send after the thread moved is stopped (D16). Nil: the newest at Send.
        public var seenUpTo: MessageRef?
        /// The quick suggestion (`sug_…`) its bubbles started from: his Send's typed card names it (`TypedCard`), so
        /// the bubbles he sends unchanged never teach his style.
        public var fromSuggestion: String?
        /// While he edits one of his messages, what he had here before (at most one): back once the edit goes or he
        /// leaves it (§10.5 "his words stay in the field").
        private var beforeEdit: [Slot] = []

        public init() {}

        /// A quick suggestion picked (on the page, or landed from its notification): its bubbles, his reading
        /// language's words as each bubble's own when translated, seen up to the message it answers.
        public init(suggestion: QuickSuggestions.Suggestion, seenUpTo: MessageRef?) {
            bubbles = suggestion.bubbles.enumerated().map { i, bubble in
                let his = suggestion.translations.flatMap { $0.indices.contains(i) ? $0[i] : nil }
                return his.map { ComposerBubble(words: $0, translated: bubble, translatedFrom: $0) }
                    ?? ComposerBubble(words: bubble)
            }
            (self.seenUpTo, fromSuggestion) = (seenUpTo, suggestion.id)
        }

        /// The field's own words: the last bubble's.
        public var text: String {
            get { bubbles.last?.words ?? "" }
            set {
                if bubbles.isEmpty {
                    bubbles = [ComposerBubble(words: newValue)]
                } else {
                    bubbles[bubbles.count - 1].words = newValue
                }
            }
        }

        /// The bubbles' words above the field.
        public var rows: [String] {
            get { bubbles.dropLast().map(\.words) }
            set { for (i, words) in newValue.enumerated() where i < bubbles.count - 1 { bubbles[i].words = words } }
        }

        /// Nothing of his: no words, attachments or target (`seenUpTo` alone keeps nothing).
        public var isEmpty: Bool { bubbles.allSatisfy(\.words.isEmpty) && attachments.isEmpty && target == nil }

        /// The bubbles that go: those with words.
        private var withWords: [ComposerBubble] {
            bubbles.filter { !$0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        }

        /// What each bubble sends, in order, with `isTranslated` whether the chat's language is translated for him;
        /// nil while any bubble may not go yet (Send muted). Bubbles with no words are skipped.
        public func outgoing(isTranslated: Bool) -> [ComposerBubble.Outgoing]? {
            var going: [ComposerBubble.Outgoing] = []
            for bubble in withWords {
                guard let one = bubble.outgoing(isTranslated: isTranslated) else { return nil }
                going.append(one)
            }
            return going
        }

        /// His typed card for `chat` (§4.6): every bubble as shown, his `files` (each already on Life's Mac) and the
        /// message he replies to, seen up to `newest` when no entry set it; editing his message, its new words alone, in
        /// its own chat. Nil while Send is muted: nothing to send, a bubble still translating, more bubbles than a card
        /// takes, or an edit of more than one bubble or with files.
        public func typedCard(
            into chat: ChatRef, isTranslated: Bool, files: [ThreadFile], newest: MessageRef?
        ) -> TypedCard? {
            guard let going = outgoing(isTranslated: isTranslated), going.count <= TypedCard.mostBubbles,
                !going.isEmpty || !files.isEmpty
            else { return nil }
            if case .editMessage(let message, let own) = target {
                guard going.count == 1, files.isEmpty else { return nil }
                return .edit(
                    message, in: own, to: going[0].text, translation: going[0].translation, composed: withWords)
            }
            let replyTo: MessageRef? = if case .reply(let message) = target { message } else { nil }
            return TypedCard(
                chat: chat, bubbles: going, composed: withWords,
                files: files, replyTo: replyTo, seenUpTo: seenUpTo ?? newest, fromSuggestion: fromSuggestion)
        }

        /// Edit his `message` in `chat`: its `words` alone in the field, what he had here kept until the edit ends.
        public mutating func edit(_ message: MessageRef, in chat: ChatRef, words: String) {
            let before = beforeEdit.first ?? self
            self = Slot()
            (target, bubbles, beforeEdit) = (.editMessage(message, chat), [ComposerBubble(words: words)], [before])
        }

        /// Its words went, or he left an edit: the field empties, or holds again what he had before the edit.
        public mutating func clear() { self = beforeEdit.first ?? Slot() }

        /// Sends given back, in order, before what he has here: their bubbles as he composed them (translations kept),
        /// their files (`file` makes each a tray attachment again) and, when he replies to nothing, the first one's
        /// reply; never their `seenUpTo` or suggestion (Send asks them anew, seen up to the newest then, unless the
        /// card a "wrote since" stopped goes again unchanged).
        public mutating func giveBack(_ sends: [ReturnedSend], file: (ThreadFile) -> Attachment) {
            bubbles = sends.flatMap(\.bubbles) + bubbles.filter { !$0.words.isEmpty }
            attachments = sends.flatMap(\.files).map(file) + attachments
            if target == nil { target = sends.lazy.compactMap(\.target).first }
            (seenUpTo, fromSuggestion) = (nil, nil)
        }
    }

    public typealias Target = ComposerTarget

    /// The chat's slot; setting an empty one drops it.
    public subscript(chat: ChatPageTarget) -> Slot {
        get { slots[chat] ?? Slot() }
        set { slots[chat] = newValue.isEmpty ? nil : newValue }
    }

    /// The chats holding something.
    public var chats: Set<ChatPageTarget> { Set(slots.keys) }

    /// Another Life, or none: nothing of the last one's composers stays.
    public func startOver() {
        translations.values.forEach { $0.cancel() }
        rewordings.values.forEach { $0.cancel() }
        translations = [:]; rewordings = [:]; rewording = []; slots = [:]
    }
}
