import Foundation
import LifeWire

/// A typed message, a draft edit or an answer to an existing request.
public enum ChatAnswer: Sendable, Equatable {
    case card(AnswerRequest)
    /// His hand edit of a draft, saved to its card. It sends nothing.
    case edit(DraftEditSubmission)
    /// Needs Life, even if the recipient network is down.
    case sendsNothing(AnswerRequest)
    case typed(OwnerComposedMessage)
}

/// How a Messaging answer ended. Out of reach restores words to the composer; never queued (D18).
public enum ChatAnswerEnd: Sendable, Equatable {
    case outOfReach
    case notAsked(String)
    case answered(ref: String, ActionState<ActionProof>)

    /// Life took the answer (it succeeded): a quick edit used, never offered again here.
    public var isTaken: Bool { if case .answered(_, .succeeded) = self { true } else { false } }

    /// Why a one-tap send didn't go, in Life's words; nil once it went.
    public var whyNotSent: String? {
        switch self {
        case .outOfReach: "Life or the chat’s app is out of reach"
        case .notAsked(let why): why
        case .answered(_, let state) where DraftDelivery(state) == .sent: nil
        case .answered(_, .failed(let failure, _)): failure.reason
        case .answered: "It wasn’t confirmed"
        }
    }

    /// It surely went, or surely did not: nothing was asked, no try reached Life, or Life ended it so. In part, handed
    /// over then refused, or with no word of its end, it is neither.
    var isForwardSettled: Bool {
        guard case .answered(_, let state) = self else { return true }
        if case .failed(let failure, _) = state, failure.hasNeverLeft { return true }
        switch DraftDelivery(state) {
        case .sent: return true
        case .notSent:
            guard case .failed(let failure, let steps) = state else { return false }
            return failure.kind != "refused" || !steps.contains { $0.kind == .handed && $0.passedAt != nil }
        case .mayHaveGone, .handed, .partlySent: return false
        }
    }
}

/// Pure settlement, delivery, lapse, refusal-copy, and message-matching rules for `ChatSends` (no UI staging).
public enum ChatSendRules {
    /// Plain-language copy for a send refusal, stripping internal schema/wire errors.
    public struct RefusalCopy: Equatable, Sendable {
        public let title: String
        public let subtitle: String?

        public init(title: String, subtitle: String?) {
            self.title = title
            self.subtitle = subtitle
        }
    }

    /// A typed card lapses 1 h after its ask (`onSilence: drop`).
    public static let lapse: TimeInterval = 3600

    /// Translates raw server/wire refusal reasons into calm, second-person copy so internal contract errors never
    /// surface verbatim in the composer.
    public static func humanizeRefusal(_ raw: String, recipient: String?) -> RefusalCopy {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        let to = recipient.flatMap { $0.isEmpty ? nil : " to \($0)" } ?? ""
        if lower.contains("seenupto") {
            return RefusalCopy(
                title: "Couldn’t send\(to)",
                subtitle: "Chat wasn’t synced yet. Your text is kept.")
        }
        if lower.contains("changed since") || lower.contains("edited since") || lower.contains("card_moved") {
            return RefusalCopy(
                title: "Draft updated",
                subtitle: "Check the latest version before sending.")
        }
        if lower.contains("was deleted") {
            return RefusalCopy(title: "Message was deleted", subtitle: nil)
        }
        if lower.contains("no longer on the mac") || lower.contains("attach it again") {
            return RefusalCopy(
                title: "Attachment missing",
                subtitle: "Attach the file again to send.")
        }
        if trimmed.isEmpty || trimmed.contains("`") || lower.hasPrefix("not asked:") || lower.hasPrefix("not sent:")
            || lower.contains("his phone") || lower.contains("his own")
        {
            return RefusalCopy(
                title: "Couldn’t send\(to)",
                subtitle: "Your text is kept. Try again in a moment.")
        }
        return RefusalCopy(title: trimmed, subtitle: nil)
    }

    /// Whether a previously asked typed card is past its 1 h lapse window and must be asked anew.
    public static func isLapsed(askedAt: Date?, now: Date, lapse: TimeInterval = Self.lapse) -> Bool {
        guard let askedAt else { return true }
        return now.timeIntervalSince(askedAt) >= lapse
    }

    /// Whether a send phase represents an outgoing send that may be dropped once all its parts appear on the page.
    public static func isComplete(_ phase: ChatSends.Phase) -> Bool {
        switch phase {
        case .sent: true
        case .ended(let failure): DraftDelivery(.failed(failure, steps: [])).isMayHaveGone
        case .held, .going: false
        }
    }

    /// Normalizes a non-sent `ActionState` into its display failure and whether any part may have left.
    static func failureOutcome(of state: ActionState<ActionProof>) -> (failure: ActionFailure, didNotGo: Bool) {
        let failure =
            if case .failed(let failure, _) = state { failure } else {
                ActionFailure(reason: "It wasn’t confirmed", retry: .no, mayHaveHappened: true)
            }
        let didNotGo = DraftDelivery(.failed(failure, steps: state.steps)) == .notSent
        return (failure, didNotGo)
    }

    /// The parts of `card` not yet shown on the page, given landed word counts and matched upload tokens.
    static func remainingParts(
        of card: OwnerComposedMessage, landedWords: Int, landedFiles: [String]
    ) -> [OwnerComposedMessage.Part] {
        var (words, files) = (landedWords, landedFiles)
        return card.parts.filter { part in
            // A captioned file comes with its words: until then, what landed is another copy of it.
            if !part.words.isEmpty {
                words -= 1
                if words < 0 { return true }
            }
            guard let place = part.file.flatMap({ files.firstIndex(of: $0.upload) }) else { return part.words.isEmpty }
            files.remove(at: place)
            return false
        }
    }

    /// Landed message counts, matched uploads per card ref, and unambiguous token -> upload mappings.
    struct LandedSnapshot: Sendable {
        let counts: [String: Int]
        let files: [String: [String]]
        let uploads: [String: String]
    }

    /// Matches shown page `messages` against active `outgoing` sends. A file can arrive before its caption; only
    /// file-only sends count that as their bubble.
    static func matchLanded(messages: [ChatMessage], outgoing: [ChatSends.Outgoing]) -> LandedSnapshot {
        let filesOnly = Set(outgoing.compactMap { $0.card.words == [""] ? $0.ref : nil })
        var (counts, files, uploads): ([String: Int], [String: [String]], [String: String]) = ([:], [:], [:])
        var waiting = Dictionary(
            outgoing.compactMap { one in one.ref.map { ($0, one.card.draft.files ?? []) } }, uniquingKeysWith: { $1 })
        for message in messages {
            guard let ref = message.sentByCard else { continue }
            for file in message.files {
                // Its bytes say which one it is. Where they can't, the first still waiting stands for it, never lending
                // its picture.
                let same = waiting[ref]?.firstIndex { $0.size != nil && $0.size == file.size }
                guard let place = same ?? waiting[ref]?.indices.first, let mine = waiting[ref]?.remove(at: place)
                else { continue }
                files[ref, default: []].append(mine.upload)
                let sent = outgoing.first { $0.ref == ref }?.card.draft.files ?? []
                let isSure = sent.allSatisfy { $0.upload == mine.upload || $0.size != mine.size }
                if same != nil, isSure { uploads[file.token] = mine.upload }
            }
            if message.hasWords || (filesOnly.contains(ref) && !message.files.isEmpty) { counts[ref, default: 0] += 1 }
        }
        return LandedSnapshot(counts: counts, files: files, uploads: uploads)
    }
}

extension OwnerComposedMessage {
    /// The outgoing option on an owner-composed request.
    public static let send = "send"
}
