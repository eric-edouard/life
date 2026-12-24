import Foundation
import UserNotifications
import Wire

/// A draft-ready notification (an agent's chat-draft card): its words, and what it keeps.
/// iOS stores a notification's userInfo on disk until it goes, so it keeps the words shown, its network's name and
/// its digest only (spec §8.1): never the chat ref, the draft's `to`, `networkIdentity` or `recent`. The tap and the answer read the
/// draft again from Life in memory, and go on only when its bubbles' digest is the kept one.
public enum DraftReadyNotification {
    /// Where the service extension keeps `Kept` (JSON) in the notification's `userInfo`, beside the pairing stamp
    /// (`OwnerRequestNotification.lifeKey`, `pairingKey`).
    public static let keptKey = "draftReady"

    /// Edit…: opens the chat page, its draft in hand.
    public static let edit = "edit"

    public static var editAction: UNNotificationAction {
        UNNotificationAction(
            identifier: edit, title: "Edit…", options: [.foreground],
            icon: UNNotificationActionIcon(systemImageName: "pencil"))
    }

    /// A draft-ready notification's actions: Send, Edit… and Later; no Send on a card that asks who its recipient is or
    /// whose draft is being redone (`isSendable`), which its Send would refuse.
    public static func actions(_ kept: Kept) -> [UNNotificationAction] {
        (kept.isSendable ? [OwnerRequestNotification.sendAction] : []) + [
            editAction, OwnerRequestNotification.laterAction,
        ]
    }

    /// A chat draft's words, one per message it sends (`bubbleWords`); none (an ordinary card, its draft drawn whole
    /// from the kept card) for a mail, a reaction, a reply or a draft with files, whose notification would not show all
    /// it sends.
    public static func words(of draft: RequestForOwner.Draft) -> [String] {
        guard draft.replacesMessage == nil, !draft.isMail, draft.reaction == nil, draft.quoted == nil,
            draft.files?.isEmpty != false
        else {
            return []
        }
        return draft.bubbleWords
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

    /// Why a card read again can't be answered from its draft-ready notification: its bubbles are not the ones shown,
    /// or what it kept no longer reads (it can't prove they are). Nil for a card the notification kept no digest for (an
    /// ordinary card).
    public static func refusal(of requestForOwner: RequestForOwner, in userInfo: [AnyHashable: Any]) -> String? {
        guard isDraftReady(userInfo) else { return nil }
        guard let kept = kept(in: userInfo) else { return changed }
        return isUnchanged(requestForOwner.draft.map(words) ?? [], kept: kept) ? nil : changed
    }

    /// Whether the notification is a draft-ready one, what it kept readable or not.
    public static func isDraftReady(_ userInfo: [AnyHashable: Any]) -> Bool { userInfo[keptKey] != nil }

    /// What a draft-ready notification keeps: the digest of the bubbles it shows (the card's push id names it), and
    /// whether its Send can answer the card.
    public struct Kept: Codable, Sendable, Equatable {
        public let digest: String
        public let isSendable: Bool

        public init(digest: String, isSendable: Bool) { (self.digest, self.isSendable) = (digest, isSendable) }
    }

    /// SHA-256, lowercase hex, over the bubbles in order, each written `<its UTF-8 byte count>:<its text>` so no two
    /// lists of bubbles join to the same bytes.
    public static func digest(of bubbles: [String]) -> String {
        let joined = bubbles.map { "\($0.utf8.count):\($0)" }.joined()
        return sha256Hex(Data(joined.utf8))
    }

    /// Whether the bubbles read again are the ones the notification showed.
    public static func isUnchanged(_ bubbles: [String], kept: Kept) -> Bool { digest(of: bubbles) == kept.digest }

    public static func title(to name: String) -> String { "Draft for \(name) is ready" }

    /// His own title over the usual one: it cannot displace the recipient from the start of a sendable preview.
    public static func title(_ own: String, over usual: String, to name: String) -> String {
        own.hasPrefix(usual) ? own : "\(name) · \(own)"
    }

    /// Who the draft is for, read back from a title shown (`title(to:)`): the name is kept nowhere else. Nil for any
    /// other title.
    public static func name(inTitle title: String) -> String? {
        let ends = Self.title(to: "\n").components(separatedBy: "\n")
        guard title.hasPrefix(ends[0]), title.hasSuffix(ends[1]), title.count > ends[0].count + ends[1].count else {
            return nil
        }
        return String(title.dropFirst(ends[0].count).dropLast(ends[1].count))
    }

    /// Every bubble whole, one per line, in order: what he sends is what he read, never clipped.
    public static func body(_ bubbles: [String]) -> String { bubbles.joined(separator: "\n") }

    /// The answer refused: the draft read again is not the one shown.
    public static let changed = "That draft changed. Open the chat"
}
