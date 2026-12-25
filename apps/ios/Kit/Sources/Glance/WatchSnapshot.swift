import Foundation

/// One waiting card summarized safely for the Watch wrist (never includes tokens or sensitive draft bodies).
public struct WatchCard: Codable, Hashable, Sendable, Identifiable {
    public var ref: String
    public var title: String
    public var cardVersion: String
    public var hasDraft: Bool
    /// Sanitized recipient/channel line for non-sensitive drafts; always `nil` when `isSensitive` is true.
    public var recipient: String?
    /// Clipped preview of non-sensitive draft text; always `nil` when `isSensitive` is true.
    public var draftPreview: String?
    public var deadline: Date?
    /// True for sign-in, admin, `verifiesOwner`, or `unlocksHost` cards (draft redacted, phone-only action).
    public var isSensitive: Bool
    public var canSend: Bool
    public var canReply: Bool
    public var canLater: Bool

    public var id: String { ref }

    public init(
        ref: String,
        title: String,
        cardVersion: String = "",
        hasDraft: Bool = false,
        recipient: String? = nil,
        draftPreview: String? = nil,
        deadline: Date? = nil,
        isSensitive: Bool = false,
        canSend: Bool = false,
        canReply: Bool = false,
        canLater: Bool = false
    ) {
        self.ref = ref
        self.title = title
        self.cardVersion = cardVersion
        self.hasDraft = hasDraft
        self.recipient = recipient
        self.draftPreview = draftPreview
        self.deadline = deadline
        self.isSensitive = isSensitive
        self.canSend = canSend
        self.canReply = canReply
        self.canLater = canLater
    }
}

/// Next upcoming calendar event summarized for the Watch.
public struct WatchEvent: Codable, Hashable, Sendable {
    public var title: String
    public var startsAt: Date
    public var place: String?

    public init(title: String, startsAt: Date, place: String? = nil) {
        self.title = title
        self.startsAt = startsAt
        self.place = place
    }
}

/// Action the Watch can ask the iPhone to run on a non-sensitive card (never queued).
public enum WatchCardAction: String, Codable, Hashable, Sendable {
    case send
    case reply
    case later
}

/// Live Watch -> iPhone card answer command. Phone re-verifies non-sensitive and `cardVersion` before acting.
public struct WatchCardAnswer: Codable, Hashable, Sendable {
    public var ref: String
    public var cardVersion: String
    public var action: WatchCardAction
    public var replyText: String?

    public init(ref: String, cardVersion: String, action: WatchCardAction, replyText: String? = nil) {
        self.ref = ref
        self.cardVersion = cardVersion
        self.action = action
        self.replyText = replyText
    }
}

/// Live iPhone -> Watch reply for a Watch card answer.
public struct WatchActionReply: Codable, Hashable, Sendable {
    public var ok: Bool
    /// Short outcome headline (e.g. `"Sent"`, `"Done"`, `"Open phone"`).
    public var outcome: String
    /// Longer explanation shown inside the Watch app.
    public var detail: String?

    public init(ok: Bool, outcome: String, detail: String? = nil) {
        self.ok = ok
        self.outcome = outcome
        self.detail = detail
    }
}

/// Complete iPhone -> Watch snapshot pushed over WatchConnectivity (`applicationContext`).
/// Contains no auth tokens, no pairing credentials, and no Hidden-in-Life content.
public struct WatchSnapshot: Codable, Hashable, Sendable {
    public static let staleAfter: TimeInterval = 60 * 60
    public static let freshnessRefresh: TimeInterval = staleAfter / 2
    public static let droppedAfter: TimeInterval = 12 * 60 * 60
    public static let maxCards = 4
    public static let maxTitleChars = 96
    public static let maxDraftChars = 120
    public static let maxWorkLines = 3

    public var sequence: UInt64
    public var sentAt: Date
    /// True when the phone unpaired or switched pairings: Watch wipes its local copy immediately.
    public var cleared: Bool
    public var cardsReadAt: Date?
    public var waitingCount: Int
    public var cards: [WatchCard]
    public var nextEventReadAt: Date?
    public var nextEvent: WatchEvent?
    public var workReadAt: Date?
    public var working: [String]

    public init(
        sequence: UInt64,
        sentAt: Date,
        cleared: Bool = false,
        cardsReadAt: Date? = nil,
        waitingCount: Int = 0,
        cards: [WatchCard] = [],
        nextEventReadAt: Date? = nil,
        nextEvent: WatchEvent? = nil,
        workReadAt: Date? = nil,
        working: [String] = []
    ) {
        self.sequence = sequence
        self.sentAt = sentAt
        self.cleared = cleared
        self.cardsReadAt = cardsReadAt
        self.waitingCount = waitingCount
        self.cards = cards
        self.nextEventReadAt = nextEventReadAt
        self.nextEvent = nextEvent
        self.workReadAt = workReadAt
        self.working = working
    }

    /// Explicit wipe snapshot pushed on unpair or pairing change.
    public static func cleared(sequence: UInt64, sentAt: Date) -> WatchSnapshot {
        WatchSnapshot(sequence: sequence, sentAt: sentAt, cleared: true)
    }

    /// Waiting cards still fresh enough to display (`< 12h` old).
    public func visibleCards(now: Date) -> [WatchCard] {
        guard !cleared, let readAt = cardsReadAt, now.timeIntervalSince(readAt) < Self.droppedAfter else {
            return []
        }
        return cards
    }

    /// Total waiting card count if fresh (`< 12h`), else `nil`.
    public func visibleWaitingCount(now: Date) -> Int? {
        guard !cleared, let readAt = cardsReadAt, now.timeIntervalSince(readAt) < Self.droppedAfter else {
            return nil
        }
        return waitingCount
    }

    public func isCardsStale(now: Date) -> Bool {
        guard !cleared, let readAt = cardsReadAt else { return false }
        let age = now.timeIntervalSince(readAt)
        return age >= Self.staleAfter && age < Self.droppedAfter
    }

    /// Upcoming event still in the future and fresh (`< 12h` old).
    public func visibleEvent(now: Date) -> WatchEvent? {
        guard !cleared, let readAt = nextEventReadAt, now.timeIntervalSince(readAt) < Self.droppedAfter else {
            return nil
        }
        return nextEvent.flatMap { $0.startsAt > now ? $0 : nil }
    }

    /// Active agent work lines (shown only while `< 1h` fresh).
    public func visibleWork(now: Date) -> [String] {
        guard !cleared, let readAt = workReadAt, now.timeIntervalSince(readAt) < Self.staleAfter else {
            return []
        }
        return working
    }

    /// Timestamps after `now` when displayed content ages out and should re-render.
    public func changeDates(after now: Date) -> [Date] {
        guard !cleared else { return [] }
        var dates: [Date] = []
        if let cardsReadAt {
            dates.append(cardsReadAt.addingTimeInterval(Self.staleAfter))
            dates.append(cardsReadAt.addingTimeInterval(Self.droppedAfter))
        }
        if let nextEventReadAt {
            dates.append(nextEventReadAt.addingTimeInterval(Self.droppedAfter))
        }
        if let startsAt = nextEvent?.startsAt {
            dates.append(startsAt)
        }
        if let workReadAt {
            dates.append(workReadAt.addingTimeInterval(Self.staleAfter))
        }
        return dates.filter { $0 > now }.sorted()
    }

    /// Whether content or freshness timestamps differ meaningfully from `previous`.
    public func hasContentChange(from previous: WatchSnapshot?) -> Bool {
        guard let previous else { return true }
        if cleared != previous.cleared { return true }
        if cleared { return false }
        if waitingCount != previous.waitingCount || cards != previous.cards
            || nextEvent != previous.nextEvent || working != previous.working
        {
            return true
        }
        if (cardsReadAt == nil) != (previous.cardsReadAt == nil)
            || (nextEventReadAt == nil) != (previous.nextEventReadAt == nil)
            || (workReadAt == nil) != (previous.workReadAt == nil)
        {
            return true
        }
        let refreshed = { (current: Date?, prior: Date?) -> Bool in
            guard let current, let prior else { return false }
            return current.timeIntervalSince(prior) >= Self.freshnessRefresh
        }
        return refreshed(cardsReadAt, previous.cardsReadAt)
            || refreshed(nextEventReadAt, previous.nextEventReadAt)
            || refreshed(workReadAt, previous.workReadAt)
    }

    /// Monotonic ordering gate: never lets a delayed delivery overwrite newer state or resurrect a wipe.
    public static func shouldAccept(_ incoming: WatchSnapshot, over current: WatchSnapshot?) -> Bool {
        guard let current else { return true }
        if incoming == current { return false }
        if incoming.sequence != current.sequence { return incoming.sequence > current.sequence }
        return incoming.sentAt > current.sentAt
    }

    /// Sanitizes and clips one card for the Watch; sensitive cards always have draftPreview and Watch actions stripped.
    public static func card(
        ref: String,
        title: String,
        cardVersion: String = "",
        hasDraft: Bool,
        recipient: String? = nil,
        draft: String?,
        deadline: Date?,
        isSensitive: Bool,
        canSend: Bool = false,
        canReply: Bool = false,
        canLater: Bool = false
    ) -> WatchCard {
        let trimmedRecipient = recipient?.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedDraft = draft?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanedRecipient: String? =
            if isSensitive {
                nil
            } else if let trimmedRecipient, !trimmedRecipient.isEmpty {
                clean(trimmedRecipient, maxChars: maxTitleChars)
            } else {
                nil
            }
        let cleanedDraft: String? =
            if isSensitive {
                nil
            } else if let trimmedDraft, !trimmedDraft.isEmpty {
                clean(trimmedDraft, maxChars: maxDraftChars)
            } else {
                nil
            }
        return WatchCard(
            ref: ref,
            title: clean(title, maxChars: maxTitleChars),
            cardVersion: cardVersion,
            hasDraft: hasDraft && !isSensitive,
            recipient: cleanedRecipient,
            draftPreview: cleanedDraft,
            deadline: deadline,
            isSensitive: isSensitive,
            canSend: canSend && !isSensitive,
            canReply: canReply && !isSensitive,
            canLater: canLater && !isSensitive
        )
    }

    /// Strips control characters, collapses whitespace, and clips to `maxChars` with an ellipsis.
    public static func clean(_ text: String, maxChars: Int) -> String {
        let stripped = String(
            text.unicodeScalars.filter { scalar in
                if scalar == "\n" || scalar == "\t" { return true }
                return !CharacterSet.controlCharacters.contains(scalar)
            })
        let collapsed =
            stripped
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard collapsed.count > maxChars else { return collapsed }
        let keep = max(1, maxChars - 1)
        let head = String(collapsed.prefix(keep)).trimmingCharacters(in: .whitespaces)
        return head + "…"
    }
}
