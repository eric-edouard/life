import Foundation
import Library

/// `read_inbox`: every open ask, what blocks first then most urgent, with the counts the badge and the tabs show.
public struct Inbox: Decodable, Sendable, Equatable {
    public let decisions: [Decision]
    public let counts: [String: Int]
    public let total: Int
    public let deadlinesToday: Int
    /// How many cards are `now` (`openingPart`): the badge; absent in a read kept before Life sent it.
    public let now: Int?
    /// The badge: the `now` cards (every card in a read kept before Life sent `now`).
    public var badge: Int { now ?? total }
    /// Every open card is in it, none cut off by the read's limit: only then does a card it lacks no longer wait.
    public var isWhole: Bool { decisions.count >= total }
    public let version: String?

    /// The badge a `read_inbox` reply gives (`badge`), for the reads that keep only one card of it: the service
    /// extension sets the app's badge from the same answer it writes a notification with. Nil when it does not decode.
    public static func badge(in inbox: String) -> Int? {
        (try? LibraryStore.feedDecoder.decode(Self.self, from: Data(inbox.utf8)))?.badge
    }
}

/// The card a tapped push opens.
public struct InboxOpening: Sendable, Equatable {
    public let decision: Decision?
    /// The push's card is no longer open: `decision` is the first one waiting instead, and the screen says so.
    public let wasAnswered: Bool
}

/// A tapped push, from the tap until a whole read asked after it lands: its card as the phone holds it (the cached
/// inbox's, else the one its notification kept), on show at once while that read decisions it.
public struct PushedCard: Sendable, Equatable {
    public let pushId: String
    /// Nil when neither the cache nor the notification held it: the read opens it.
    public let decision: Decision?
    public let tappedAt: Date

    public init(pushId: String, in read: Inbox?, notified: Decision?, at tappedAt: Date) {
        self.pushId = pushId
        decision = read?.decisions.first { $0.pushId == pushId } ?? notified
        self.tappedAt = tappedAt
    }

    /// Where it opens before any read: its card, when one is in hand.
    public var opening: InboxOpening? { decision.map { InboxOpening(decision: $0, wasAnswered: false) } }

    /// The inbox while it is checked: the read, with the card first when the read does not list it (a one-card inbox
    /// when nothing was read), unless his answer took it out since the tap (`answeredSinceTap`): a read cut off by its
    /// limit never puts an answered card back.
    public func shown(in read: Inbox?, answeredSinceTap: Set<String>) -> Inbox? {
        guard let decision, !answeredSinceTap.contains(decision.ref),
            read?.decisions.contains(where: { $0.ref == decision.ref }) != true
        else { return read }
        let read =
            read ?? Inbox(decisions: [], counts: [:], total: 0, deadlinesToday: 0, now: 0, version: nil)
        var counts = read.counts
        counts[decision.group.rawValue, default: 0] += 1
        return Inbox(
            decisions: [decision] + read.decisions, counts: counts, total: read.total + 1,
            deadlinesToday: read.deadlinesToday,
            now: read.now.map { $0 + (decision.openingPart == .now ? 1 : 0) }, version: nil)
    }

    /// What a read asked at `asked` makes of it: nil while it says nothing yet (asked before the tap, or cut off by its
    /// limit before the card), else where the push opens: its card, or the first one waiting when it was answered
    /// elsewhere.
    public func checked(by read: Inbox, askedAt asked: Date) -> InboxOpening? {
        let opening = read.opening(pushId: pushId)
        return asked > tappedAt && (read.isWhole || !opening.wasAnswered) ? opening : nil
    }
}

extension Inbox {
    public func opening(pushId: String) -> InboxOpening {
        guard let decision = decisions.first(where: { $0.pushId == pushId }) else {
            return InboxOpening(decision: decisions.first, wasAnswered: true)
        }
        return InboxOpening(decision: decision, wasAnswered: false)
    }
}

/// Where one row of the guesses' card stands: both answers on offer, its answer going to Life, or answered.
public enum GuessState: Equatable, Sendable {
    case rest
    case sending(yes: Bool)
    case answered(yes: Bool)
}

extension ActionState {
    /// A guesses' row's state, from his answer's own state first (`words`, his answer on it here, "Yes" or "No"):
    /// working, then answered as soon as Life confirmed, never back at rest while the read that drops it is under way.
    /// A row whose answer ended elsewhere (a read without it, after his answer) stays answered; a refused one is at rest.
    public func guessState(words: String?, isOpen: Bool) -> GuessState {
        let yes = words == "Yes"
        switch self {
        case .running: return .sending(yes: yes)
        case .succeeded: return .answered(yes: yes)
        case .failed: return .rest
        case .idle: return !isOpen && words != nil ? .answered(yes: yes) : .rest
        }
    }
}

extension [Decision] {
    /// The guesses' card's rows: those he met (`met`, in their order) that are still open or that he answered here
    /// (`answered`), then the open ones new to him. A row another answer took away (his "Same person" folding a guess
    /// with its own rows) leaves, never staying with answers Life would refuse.
    public static func guessRows(met: [Decision], open: [Decision], answered: Set<String>) -> [Decision] {
        met.filter { row in answered.contains(row.ref) || open.contains { $0.ref == row.ref } }
            + open.filter { row in !met.contains { $0.ref == row.ref } }
    }
}
