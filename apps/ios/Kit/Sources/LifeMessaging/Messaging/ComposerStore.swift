import LifeWire
import Foundation
import Observation

/// What each chat page's composer holds, by chat, for the session: his half-typed words, the bubble rows going, the
/// attachments and their uploads, the message he replies to or edits, and the newest message he had seen. The only
/// copy: a chat's field, `MessagingStore` and RootView read it, so a chat's words survive tabs, other chats, sheets and
/// the page being popped. A slot is dropped once empty, and all of them on a pairing change. Generic over the
/// attachment so Kit never sees UIKit (the app's is `AskAttachment`). Life's own field keeps its own state.
@preconcurrency
@MainActor @Observable
public final class ComposerStore<Attachment: Equatable> {
    private var slots: [ChatPageTarget: Slot] = [:]

    @ObservationIgnored private var translations: [ChatPageTarget: Task<TranslationIssue?, Never>] = [:]
    @ObservationIgnored private var rewordings: [ChatPageTarget: Task<MCPError?, Never>] = [:]
    private let sleep: @Sendable (Duration) async throws -> Void
    public private(set) var rewording: Set<ChatPageTarget> = []
    public enum TranslationIssue: Equatable, Sendable { case missing(from: String, to: String) }

    @preconcurrency
    public init(sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.sleep = sleep
    }

    /// Where the words being translated are: a chat's own, or those of the draft he edits there.
    public struct Words {
        let read: @MainActor () -> [ComposerBubble]
        let write: @MainActor (Int, ComposerBubble) -> Void
        @preconcurrency
        public init(
            read: @escaping @MainActor () -> [ComposerBubble], write: @escaping @MainActor (Int, ComposerBubble) -> Void
        ) { (self.read, self.write) = (read, write) }
    }
    private func own(_ chat: ChatPageTarget) -> Words {
        Words(read: { self[chat].bubbles }, write: { self[chat].bubbles[$0] = $1 })
    }

    /// One translation per composer, superseded by its next words or pairing. The platform translator is injected.
    @preconcurrency
    public func translate(
        in chat: ChatPageTarget, of edited: Words? = nil, into language: String, his: String,
        using translate: @escaping @MainActor (String, String, String) async throws -> String
    ) async -> TranslationIssue? {
        translations[chat]?.cancel()
        let words = edited ?? own(chat)
        let work = Task { [self] () -> TranslationIssue? in
            do { try await sleep(.milliseconds(350)) } catch { return nil }
            for (index, bubble) in words.read().enumerated() where !bubble.words.isEmpty {
                guard !Task.isCancelled else { return nil }
                let source = ChatLanguage.detect(bubble.words)
                let from: String
                let to: String
                let text: String
                let isBack: Bool
                if bubble.translatedFrom != bubble.words, let source, ChatLanguage.isSame(source, language) {
                    update(bubble, at: index, in: words) {
                        $0.translated = bubble.words; $0.translatedFrom = bubble.words; $0.isReworded = false
                    }
                    continue
                }
                if bubble.translatedFrom != bubble.words {
                    (from, to, text, isBack) = (source ?? his, language, bubble.words, false)
                } else if bubble.isReworded, bubble.backTranslation == nil, let translated = bubble.translated {
                    (from, to, text, isBack) = (language, his, translated, true)
                } else {
                    continue
                }
                do {
                    let made = try await translate(text, from, to)
                    guard !Task.isCancelled else { return nil }
                    update(bubble, at: index, in: words) {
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

    /// Better wording shares the composer's lifetime and never writes over words changed during the request. `only`: the
    /// one message to reword (the one of a draft in the field); nil, each.
    @preconcurrency
    public func betterWording(
        in chat: ChatPageTarget, of edited: Words? = nil, only: Int? = nil,
        using reword: @escaping @MainActor (String) async -> Result<String, MCPError>
    ) async -> MCPError? {
        guard !rewording.contains(chat) else { return nil }
        rewording.insert(chat)
        let words = edited ?? own(chat)
        let work = Task { [self] () -> MCPError? in
            for (index, bubble) in words.read().enumerated()
            where !bubble.words.isEmpty && (only == nil || only == index) {
                let result = await reword(bubble.words)
                guard !Task.isCancelled else { return nil }
                switch result {
                case .success(let better):
                    update(bubble, at: index, in: words) {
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

    /// By position, not words: two bubbles can hold the same words. Words changed there since: nothing to update.
    private func update(
        _ bubble: ComposerBubble, at index: Int, in words: Words, _ change: (inout ComposerBubble) -> Void
    ) {
        let now = words.read()
        guard now.indices.contains(index), now[index].words == bubble.words else { return }
        var changed = now[index]
        change(&changed)
        words.write(index, changed)
    }

    /// One chat's composer.
    public struct Slot: Equatable {
        /// The bubbles he sends, in order: the rows above the field (Sends given back), then the field's own words, the last.
        public var bubbles: [ComposerBubble] = []
        /// Each carries its own upload's state (going, sent, failed).
        public var attachments: [Attachment] = []
        public var target: Target?
        /// The newest message on the page when the words entered the field (his first keystroke), so a send after the
        /// thread moved is stopped (D16). Nil: the newest at Send.
        public var seenUpTo: MessageRef?
        /// While he edits one of his messages, what he had here before (at most one): back once the edit goes or he
        /// leaves it (§10.5 "his words stay in the field").
        private var beforeEdit: [Self] = []

        public init() {}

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

        /// Build the exact bubbles, uploaded files, reply and read position for this chat. Edits replace one message's words.
        /// Return nil for empty, translating or oversized drafts, or edits with files or multiple bubbles.
        public func ownerComposedMessage(
            into chat: ChatRef, isTranslated: Bool, files: [ThreadFile], newest: MessageRef?
        ) -> OwnerComposedMessage? {
            guard let going = outgoing(isTranslated: isTranslated), going.count <= OwnerComposedMessage.mostBubbles,
                !going.isEmpty || !files.isEmpty
            else { return nil }
            if case .editMessage(let message, let own) = target {
                guard going.count == 1, files.isEmpty else { return nil }
                return .edit(
                    message, in: own, to: going[0].text, translation: going[0].translation, composed: withWords)
            }
            let replyTo: MessageRef? = if case .reply(let message) = target { message } else { nil }
            return OwnerComposedMessage(
                chat: chat, bubbles: going, composed: withWords,
                files: files, replyTo: replyTo, seenUpTo: seenUpTo ?? newest)
        }

        /// Edit his `message` in `chat`: its `words` alone in the field, what he had here kept until the edit ends.
        public mutating func edit(_ message: MessageRef, in chat: ChatRef, words: String) {
            let before = beforeEdit.first ?? self
            self = Self()
            (target, bubbles, beforeEdit) = (.editMessage(message, chat), [ComposerBubble(words: words)], [before])
        }

        /// Its words went, or he left an edit: the field empties, or holds again what he had before the edit.
        public mutating func clear() { self = beforeEdit.first ?? Self() }

        /// Sends given back, in order, before what he has here: their bubbles as he composed them (translations kept),
        /// their files (`file` makes each a tray attachment again) and, when he replies to nothing, the first one's
        /// reply; never their `seenUpTo` (Send asks them anew, seen up to the newest then, unless the card a "wrote
        /// since" stopped goes again unchanged).
        public mutating func giveBack(_ sends: [ReturnedSend], file: (ThreadFile) -> Attachment) {
            bubbles = sends.flatMap(\.bubbles) + bubbles.filter { !$0.words.isEmpty }
            attachments = sends.flatMap(\.files).map(file) + attachments
            if target == nil { target = sends.lazy.compactMap(\.target).first }
            seenUpTo = nil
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
