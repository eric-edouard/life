import Foundation
import Glance
import LifeWire

/// Pure mapping from Life's phone state to sanitized Watch snapshot components, matching Wear OS's exact
/// non-sensitive card filter and untruncated send guard.
public enum WatchSnapshotBuilder {
    /// True for cards that carry passwords, sign-ins, or owner-verification gates (never show draft text or actions on Watch).
    public static func isSensitiveCard(_ card: RequestForOwner) -> Bool {
        card.isSignIn || card.isAdminRun
            || card.options.contains {
                $0.verifiesOwner == true || $0.unlocksHost == true || $0.signsIn == true || $0.runsAdmin == true
            }
    }

    /// True only when the Watch shows 100% of a plain chat draft untruncated and Life allows one-tap send.
    public static func canSendOnWatch(_ card: RequestForOwner) -> Bool {
        guard !isSensitiveCard(card), !card.isRedoing, card.wroteSince == nil,
            let draft = card.draft, draft.sendBlocked == nil,
            (draft.mentions ?? []).isEmpty,
            (card.reviewFiles ?? []).isEmpty,
            !DraftReadyNotification.words(of: draft).isEmpty,
            OwnerRequestNotification.answer(OwnerRequestNotification.send, typed: nil, to: card) != nil
        else { return false }
        let text = draft.bubbleWords.joined(separator: " ")
        let cleaned = WatchSnapshot.clean(text, maxChars: Int.max)
        return !cleaned.isEmpty && cleaned.count <= WatchSnapshot.maxDraftChars
    }

    /// Summarizes waiting cards safely for the Watch. Returns `nil` when Hidden in Life is revealed so hidden items
    /// never leak onto the wrist.
    public static func cards(
        in read: ThreadRead,
        readAt: Date,
        showsHiddenInLife: Bool,
        isGone: (RequestThreadItem) -> Bool = { _ in false }
    ) -> (readAt: Date, waitingCount: Int, cards: [WatchCard])? {
        guard !showsHiddenInLife else { return nil }
        let waiting = read.waiting
            .filter { !isGone($0) }
            .compactMap(\.requestForOwner)
            .sorted { ($0.deadline ?? .distantFuture) < ($1.deadline ?? .distantFuture) }
        let items = waiting.prefix(WatchSnapshot.maxCards).map(watchCard(for:))
        return (readAt: readAt, waitingCount: waiting.count, cards: items)
    }

    /// Converts one `RequestForOwner` into a sanitized `WatchCard`.
    public static func watchCard(for card: RequestForOwner) -> WatchCard {
        let sensitive = isSensitiveCard(card)
        let draft = (sensitive || card.isRedoing || card.wroteSince != nil) ? nil : card.draft
        let draftText = draft?.bubbleWords.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        let recipient = draft.map { draft in
            let name = DraftDestination.shownName(draft.to, isGuessed: card.isRecipientGuessed)
            let channel = draft.channel.map { " on \(NetworkName.name($0))" } ?? ""
            return name + channel
        }
        return WatchSnapshot.card(
            ref: card.ref,
            title: card.title,
            cardVersion: card.cardVersion,
            hasDraft: draft != nil,
            recipient: recipient,
            draft: draftText,
            deadline: card.deadline,
            isSensitive: sensitive,
            canSend: canSendOnWatch(card),
            canReply: !sensitive
                && OwnerRequestNotification.answer(OwnerRequestNotification.reply, typed: "x", to: card) != nil,
            canLater: !sensitive
                && OwnerRequestNotification.answer(OwnerRequestNotification.later, typed: nil, to: card) != nil
        )
    }

    public static func event(from event: HomeGlance.Event?) -> WatchEvent? {
        event.map {
            WatchEvent(
                title: WatchSnapshot.clean($0.title, maxChars: WatchSnapshot.maxTitleChars),
                startsAt: $0.startsAt,
                place: $0.place.map { WatchSnapshot.clean($0, maxChars: WatchSnapshot.maxTitleChars) }
            )
        }
    }

    public static func workLines(from doing: [String]) -> [String] {
        doing.prefix(WatchSnapshot.maxWorkLines).map { WatchSnapshot.clean($0, maxChars: WatchSnapshot.maxTitleChars) }
    }
}
