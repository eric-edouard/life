import Foundation

/// A draft card's answers as its answer bar (`DraftAnswerBar`) draws them, picked by each option's role and marks,
/// never by its words: Send (the outgoing option), Discard (`role == discard`, sending nothing), Later and "No reply
/// needed" (`role == no-reply`, sending nothing, whatever its minted id).
public struct DraftAnswers: Sendable, Equatable {
    public let send: RequestForOwner.Option?
    public let discard: RequestForOwner.Option?
    public let closes: RequestForOwner.Option?
    /// The card's other one-tap answers that send nothing, in its order: never an asker's Drop or plain no, which
    /// live in ••• alone (`menu`).
    public let others: [RequestForOwner.Option]
    /// What ••• holds besides the other answers, as the card's ••• holds it (`RequestForOwner.overflowMenuOptions`):
    /// "No reply needed" first, and then, only without it, the asker's plain no and Drop (Drop last).
    public let menu: [RequestForOwner.Option]
    /// When a one-tap Later brings it back (its put-off option's `askAgainAt`, else the card's); nil: no Later, since
    /// Life names the return time and the phone never picks one (SHARED-RULES §11).
    public let laterAt: Date?
    /// Whether Later is offered: only with Life's return time.
    public var hasLater: Bool { laterAt != nil }
    /// The card carries a debt or a payment ("The debt stays owed." under its Drop).
    public let isDebt: Bool
    private let askAgainAt: Date?

    public init(options: [RequestForOwner.Option], askAgainAt: Date? = nil, isDebt: Bool = false) {
        // A put-off, by its role alone (`later` or `put-off`), whatever its id: the bar's own Later stands for it.
        let isPutOff: (RequestForOwner.Option) -> Bool = { $0.isPutOff }
        let send = options.first { $0.outgoing == true && $0.takes == nil }
        let discard = options.first { $0.isDiscard && $0.outgoing != true }
        // Life's "No reply needed", by its role alone: its id may be minted (`no-reply-2`) and its words are the asker's.
        let closes = options.first { RequestForOwner.isNoReplyNeeded($0, isDraft: true) && $0.id != discard?.id }
        let picked = Set([send?.id, discard?.id, closes?.id].compactMap(\.self))
        (self.send, self.discard, self.closes) = (send, discard, closes)
        // "Not yet" waits for Life's return time like Later does: hidden until the wire names one.
        let isUnbackedNotYet: (RequestForOwner.Option) -> Bool = {
            $0.role == .notYet && ($0.askAgainAt ?? askAgainAt) == nil
        }
        let isMenu: (RequestForOwner.Option) -> Bool = { RequestForOwner.isOverflowMenuAction($0, isDraft: true) }
        others = options.filter {
            !picked.contains($0.id) && !isPutOff($0) && !isUnbackedNotYet($0) && !isMenu($0) && $0.outgoing != true
                && $0.takes == nil
        }
        menu = RequestForOwner.overflowMenuOptions(options.filter { $0.id != discard?.id }, isDraft: true)
        laterAt = options.first(where: \.isPutOff)?.askAgainAt ?? askAgainAt
        (self.askAgainAt, self.isDebt) = (askAgainAt, isDebt)
    }

    /// What an answer does, in one plain line from the wire alone (`option.closes`, its role, `askAgainAt`), the same
    /// line the card shows (`RequestForOwner.effect`); nil when the wire says nothing, never guessed from its words.
    public func effect(of option: RequestForOwner.Option, now: Date) -> String? {
        RequestForOwner.effect(
            of: option, isNoReply: option.id == closes?.id, isDrop: isDrop(option), isDebt: isDebt,
            askAgainAt: askAgainAt, now: now)
    }

    /// An asker's Drop: destructive in •••, never "No reply needed".
    public func isDrop(_ option: RequestForOwner.Option) -> Bool {
        option.id != closes?.id && RequestForOwner.isDrop(option, isDraft: true)
    }

    /// "Back <when>" under Later: Life's return time; nil with no Later.
    public func laterEffect(now: Date) -> String? {
        laterAt.map { LaterWords.backLine($0, now: now) }
    }

    /// The answer an option's tap gives, naming `cardVersion` on anything but a put-off.
    public static func answer(
        _ option: RequestForOwner.Option, ref: String, cardVersion: String
    ) -> AnswerRequest {
        AnswerRequest(ref: ref, options: [option.id], cardVersion: cardVersion)
    }
}
