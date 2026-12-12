import LifeWire
import LifeUI
import SwiftUI
import UIKit

// The thread's components (docs/design/2026-11-23-chat-first/2026-11-25-app-v4-design-system.md): what the screens are built
// from. Pure views over plain values, no store: the catalog shows each in every state, and a screen only assembles.

/// A mark on a message: the rating's three marks, and 👀 for work handed on. Monotone in Life's interface (owner,
/// 26 Nov 2026). A reaction is never his OK and never `said`.
enum Reaction: String, CaseIterable {
    case handedOn = "👀"
    case down = "👎"
    case up = "👍"
    case delighted = "🤩"

    /// The three he gives: the rating's and a reaction's.
    static let rating: [Reaction] = [.down, .up, .delighted]
}

extension RatingMark {
    /// The wire's mark for each of the rating's three: 👎 is bad, 👍 is okay, 🤩 is good (delighted). The one mapping.
    static func of(_ reaction: Reaction) -> RatingMark {
        switch reaction {
        case .down: .bad
        case .up: .okay
        case .delighted: .good
        case .handedOn: .unknown
        }
    }
}

/// Life's thinking mark: three dots that rise in turn (still under Reduce Motion).

extension View {
    /// An accessibility id for the end-to-end tests, when there is one. Never on a container: it overrides its children's.
    @ViewBuilder func identified(_ id: String?) -> some View {
        if let id { accessibilityIdentifier(id) } else { self }
    }
}

/// His question heads its turn, in a trailing bubble in the threaded layout. `waiting` goes when he is back, `failed` is
/// tapped to ask again; Life's mark sits on the bubble's top corner, as a message reaction does, and pops in.

/// A version he redrafted past: a faded row above the one that replaced it, its face, its words and why (v3's `.a-old`).

/// A long task's mark: a still ring in `muted` that fills at each milestone (docs/brand.md). It never turns, so it never
/// reads as a spinner (owner, 26 Nov 2026).

/// Where an item of the thread stands, as its row draws it.
enum ItemState: Hashable {
    case needsYou, later, waitingOnSomeone, settled, outdated, queued, stopped
    /// Life is looking for the step done (his "I paid it"): a spinner and its line, until it says.
    case looking
    /// Handed off: the pie's fill and the estimate ("About 20 min", then "About 10 min left").
    case underWay(progress: Double, estimate: String?)
    /// A send he undid: the outcome, in his words' place ("Unsent for everyone").
    case undone(String)

    /// Which state it is, whatever it carries: a change of kind is what the row shows (a progress tick is not).
    var kind: String {
        switch self {
        case .underWay: "underWay"
        case .undone: "undone"
        default: "\(self)"
        }
    }
}

/// Whose face an item has: a person's picture or initial (who asks), else a mark (a thing with no one behind it).
enum ItemFace: Equatable {
    case party(Party)
    case initial(String)
    /// A network's own mark (`NetworkMark`): a fix of a network that signed Life out.
    case network(String)
    /// An SF Symbol (onboarding's rows).
    case symbol(String)
    /// An icon Life names by key (`LifeIcon`): the ask's own, else its matter's.
    case icon(String)
    /// The matter's icon the prototype draws with its own mark (a place's pin, a bank).
    case mark(Glyph.Mark)
}

/// One item of the thread as a bare row that unfolds (v3's row): its 40 pt face, the title, a line under it that says how
/// it stands (a settled one starts with a green tick), and a chevron. A tap unfolds its card under the row, on the wash
/// with the corners of a card; alone (an ask shown on its own) the row and its card are one dark card, with no chevron.

/// An item's round face, 40 pt (v3's `.disc`): who asks, else a mark. It grows with the text size. Bare (a chat row's
/// lead, `ChatLinkRow`): the mark alone at `bare` points in the words' colour, no disc behind it.

/// "How am I doing?": one quiet pill under a settled ask, its own row. A tap keeps the picked mark, says "Thanks" and
/// dims the row; the cross takes it away.

/// What the one out-of-reach mark says, the same `NoticeBlock` in the thread (`Notices`) and on every Messaging screen:
/// the title and mark by why Life can't be reached, with since when beside the title (so the line under it stays
/// short at any text size), and Messaging's own words, where nothing waits to go (P6).
struct OutOfReachNotice: Equatable {
    let title: String
    let mark: Glyph.Mark
    /// Under the title in Messaging; the thread says what waits instead (`Notices`).
    let messagingWords: String

    static func of(isOffline: Bool) -> OutOfReachNotice {
        isOffline
            ? OutOfReachNotice(
                title: "You’re offline", mark: .offline, messagingWords: PhoneCopy.connectToChangeChats)
            : OutOfReachNotice(
                title: GlanceCopy.yourComputerIsnTAnswering, mark: .mac,
                messagingWords: "Chat changes are unavailable until your computer answers")
    }

    /// The thread's title, then since when, on the chat rows' clock (the phone's locale; past today, their day):
    /// "You're offline · since 5:00 PM", "… · since Mon".
    func title(since: Date?, now: Date = Date()) -> String {
        since.map { "\(title) · \(unbroken("since \(Self.time($0, now: now))"))" } ?? title
    }

    /// Messaging's line under the plain title, since when first, so the title never wraps on a dangling "·":
    /// "Since 14:05. Chat changes are unavailable until your computer answers".
    func messagingLine(since: Date?, now: Date = Date()) -> String {
        since.map { "Since \(Self.time($0, now: now)). \(messagingWords)" } ?? messagingWords
    }

    /// The hour today, a day before (the chat rows' clock).
    private static func time(_ date: Date, now: Date) -> String {
        chatRowTimeOf(date, now: now, calendar: .autoupdatingCurrent)
    }
}

/// A notice Life starts, an ask's header only: a round icon, the title, one muted line; no tap, no answers (the design
/// "into the chat", 30 Nov 2026).
