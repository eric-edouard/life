import CryptoKit
import Foundation
import UserNotifications
import Wire

/// A draft-ready notification (an agent's chat-draft card, or a quick suggestion): its words, and what it keeps.
/// iOS stores a notification's userInfo on disk until it goes, so it keeps the words shown and ids only (spec §8.1):
/// never the chat ref, the draft's `to`, `networkIdentity`, `recent` or `forMessage`. The tap and the answer read the
/// draft again from Life in memory, and go on only when its bubbles' digest is the kept one.
public enum DraftReadyNotification {
    /// Where the service extension keeps `Kept` (JSON) in the notification's `userInfo`, beside the pairing stamp
    /// (`DecisionNotification.lifeKey`, `pairingKey`).
    public static let keptKey = "draftReady"

    /// The `kind` of a quick suggestion's push (`chat.suggestions_ready`, `host/suggestion-sync.ts`).
    public static let suggestionKind = "chat.suggestions_ready"
    /// A suggestion's push (`ALERTS`): the fixed words, no Send, until the service reads it.
    public static let suggestionCategory = "life.suggestion"
    /// A suggestion the service read: Send, on the Watch too.
    public static let suggestionSendCategory = "life.suggestion.send"
    /// Edit…: opens the chat page, its draft in hand.
    public static let edit = "edit"

    public static var editAction: UNNotificationAction {
        UNNotificationAction(
            identifier: edit, title: "Edit…", options: [.foreground],
            icon: UNNotificationActionIcon(systemImageName: "pencil"))
    }

    /// A draft-ready notification's actions: Send, Edit… and, on an agent's card, Later. A suggestion has no Later
    /// (nothing holds it: a newer message replaces it).
    public static func actions(isSuggestion: Bool) -> [UNNotificationAction] {
        [DecisionNotification.sendAction, editAction] + (isSuggestion ? [] : [DecisionNotification.laterAction])
    }

    /// A chat draft's words, one per message it sends; none (an ordinary card, its draft drawn whole from the kept
    /// card) for a mail, a reaction, a reply or a draft with files, whose notification would not show all it sends.
    /// ponytail: `text` alone until lane 1's `Draft.bubbleWords` lands (PR D, §8.1); a bubbles card then reads its
    /// bubbles here.
    public static func words(of draft: Decision.Draft) -> [String] {
        guard !draft.isMail, draft.reaction == nil, draft.quoted == nil, draft.files?.isEmpty != false,
            let text = draft.text
        else { return [] }
        return [text]
    }

    /// A suggestion push's words and ids from its read: the suggestion Life made first, into its chat; nil when the
    /// read holds none (the push keeps its fixed words, no Send).
    public static func written(_ read: QuickSuggestions) -> (title: String, body: String, kept: Kept)? {
        guard read.state == .ready, let chat = read.chat, let first = read.suggestions?.first, !first.bubbles.isEmpty
        else { return nil }
        return (title(to: chat.name), body(first.bubbles), Kept(suggestion: first.id, digest: digest(of: first.bubbles)))
    }

    /// What `userInfo` keeps under `keptKey`, if it reads.
    public static func kept(in userInfo: [AnyHashable: Any]) -> Kept? {
        (userInfo[keptKey] as? String).flatMap { try? JSONDecoder().decode(Kept.self, from: Data($0.utf8)) }
    }

    /// `kept` as `userInfo` keeps it.
    public static func keptText(_ kept: Kept) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return String(decoding: (try? encoder.encode(kept)) ?? Data(), as: UTF8.self)
    }

    /// Why a card read again can't be answered from its draft-ready notification: its bubbles are not the ones shown.
    /// Nil for a card the notification kept no digest for (an ordinary card).
    public static func refusal(of decision: Decision, in userInfo: [AnyHashable: Any]) -> String? {
        guard let kept = kept(in: userInfo) else { return nil }
        return isUnchanged(decision.draft.map(words) ?? [], kept: kept) ? nil : changed
    }

    /// What a draft-ready notification keeps: the suggestion's id (none for a card: its push id names it) and the
    /// digest of the bubbles it shows.
    public struct Kept: Codable, Sendable, Equatable {
        public let suggestion: String?
        public let digest: String

        public init(suggestion: String? = nil, digest: String) {
            (self.suggestion, self.digest) = (suggestion, digest)
        }
    }

    /// SHA-256, lowercase hex, over the bubbles in order, each written `<its UTF-8 byte count>:<its text>` so no two
    /// lists of bubbles join to the same bytes.
    public static func digest(of bubbles: [String]) -> String {
        let joined = bubbles.map { "\($0.utf8.count):\($0)" }.joined()
        return SHA256.hash(data: Data(joined.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Whether the bubbles read again are the ones the notification showed.
    public static func isUnchanged(_ bubbles: [String], kept: Kept) -> Bool { digest(of: bubbles) == kept.digest }

    public static func title(to name: String) -> String { "Draft for \(name) is ready" }

    /// Every bubble whole, one per line, in order: what he sends is what he read, never clipped.
    public static func body(_ bubbles: [String]) -> String { bubbles.joined(separator: "\n") }

    /// The fixed words of a push the service couldn't read (gone, none, timed out, the Mac asleep): no Send.
    public static let fallback = "A draft is ready"
    /// The answer refused: the draft read again is not the one shown.
    public static let changed = "That draft changed. Open the chat"
    /// The tap found the draft gone: answered, withdrawn or replaced.
    public static let handled = "That draft was already handled"
}
