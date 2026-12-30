import Foundation

/// What a long-pressed message's menu offers beyond Copy and Hide in Life (§10.5, pick `messaging-message-menu`), each
/// only where the chat takes it now: Reply (the chat takes replies), Edit and Unsend (his own message, inside the chat's
/// window), Forward… (words or files all on the Mac), Translate (their words, or a voice note's transcript, to read, from a language he reads with
/// effort). None for a call, a line of the chat's, a message its sender deleted, or one he hid.
public enum MessageAct: Equatable, Sendable {
    case reply
    case edit
    /// The window the confirmation names, in seconds after the send; nil: no limit.
    case unsend(window: Int?)
    case forward
    case translate
}

extension ChatMessage {
    /// Whether it carries words of its own, not only files.
    public var hasWords: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Its menu's acts in order, by what its chat takes (`takes`, nil where it can't send), whether its
    /// language is one he reads translated (`isTranslated`), at `now`.
    public func acts(takes: ChatTakes?, isTranslated: Bool, now: Date) -> [MessageAct] {
        guard kind != .call, kind != .system, deleted == nil, !hidden else { return [] }
        var acts: [MessageAct] = []
        if takes?.reply == true { acts.append(.reply) }
        if fromMe, hasWords, files.isEmpty, let edit = takes?.edit, edit.isOpen(sentAt: at, now: now),
            edit.maxCount.map({ (edited?.versions ?? 1) - 1 < $0 }) ?? true
        {
            acts.append(.edit)
        }
        if fromMe, let unsend = takes?.unsend, unsend.isOpen(sentAt: at, now: now) {
            acts.append(.unsend(window: unsend.maxAgeS))
        }
        if hasWords || !files.isEmpty, files.allSatisfy(\.present) { acts.append(.forward) }
        let isHeard = voice?.transcript.map { !$0.isEmpty } ?? false
        if hasWords || isHeard, isTranslated { acts.append(.translate) }
        return acts
    }
}
