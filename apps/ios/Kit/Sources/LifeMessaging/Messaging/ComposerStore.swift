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
    /// The chat each page's composer sends into now, as it resolves it (a merged page has several).
    public var destinations: [ChatPageTarget: ChatRef] = [:]

    @ObservationIgnored private var translations: [ChatPageTarget: Task<MCPError?, Never>] = [:]

    @preconcurrency
    public init() {}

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

    /// Translates each message whose words changed, for his review of what goes: one run per composer, superseded by the
    /// next or by a pairing. A message already translated keeps it, so a second look opens at once; words already in the
    /// chat's language go as typed.
    @preconcurrency
    public func translate(
        in chat: ChatPageTarget, of edited: Words? = nil, into language: String,
        using translate: @escaping @MainActor (String) async -> Result<TranslatedText, MCPError>
    ) async -> MCPError? {
        translations[chat]?.cancel()
        let words = edited ?? own(chat)
        let work = Task { [self] () -> MCPError? in
            for (index, bubble) in words.read().enumerated()
            where !bubble.words.isEmpty && bubble.translatedFrom != bubble.words {
                let made: TranslatedText
                if ChatLanguage.isWritten(bubble.words, in: language) {
                    made = TranslatedText(text: bubble.words, back: bubble.words)
                } else {
                    switch await translate(bubble.words) {
                    case .success(let answer): made = answer
                    case .failure(let error): return Task.isCancelled ? nil : error
                    }
                }
                guard !Task.isCancelled else { return nil }
                update(bubble, at: index, in: words) {
                    ($0.translated, $0.translatedFrom) = (made.text, bubble.words)
                    ($0.backTranslation, $0.differs) = (made.back, made.differs)
                }
            }
            return nil
        }
        translations[chat] = work
        let error = await withTaskCancellationHandler(operation: { await work.value }, onCancel: work.cancel)
        if translations[chat] == work { translations[chat] = nil }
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
        /// The newest message on the page when the words entered the field (his first keystroke): which
        /// network the words go on. Nil: the newest at Send.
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

        /// What his Send stands for while his dictation is written: where it goes, what it answers, the words and `files`
        /// beside it. Any of it changed since (a Send given back, another reply), the words wait for his next Send.
        public func sendStake(into chat: ChatRef?, files: [String]) -> String {
            String(reflecting: [
                chat?.description ?? "", String(describing: target), String(reflecting: bubbles.map(\.words)),
                String(reflecting: files),
            ])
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
        /// reply; never their `seenUpTo` (Send asks them anew, seen up to the newest then).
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

    /// Whether what he has here, sent, removes `draft`: his new message takes the place of every other one waiting for
    /// the chat (the server's `isNewMessageDraft`). An edit of a message he sent, or of a reaction, removes nothing.
    public func removes(_ draft: RequestForOwner.Draft, in chat: ChatPageTarget) -> Bool {
        let slot = self[chat]
        if case .editMessage = slot.target { return false }
        return draft.isNewMessage && draft.channel != nil && draft.channel == destinations[chat]?.source
            && (!slot.attachments.isEmpty
                || slot.bubbles.contains { !$0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
    }

    /// The chats holding something.
    public var chats: Set<ChatPageTarget> { Set(slots.keys) }

    /// Another Life, or none: nothing of the last one's composers stays.
    public func startOver() {
        translations.values.forEach { $0.cancel() }
        translations = [:]; slots = [:]; destinations = [:]
    }
}
