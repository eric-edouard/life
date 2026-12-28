import Foundation
import Glance
import LifeUI
import LifeWire
import SwiftUI

extension EnvironmentValues {
    /// Why Life cannot be reached right now, injected by `View.stores(in:)` so `DesignSystem` views never name `Connector`.
    @Entry var lifeReach: AskedAsk.Reach = .here
}

/// What the one out-of-reach mark says, the app's `ConnectionToast` and a sheet's inline `MessagingOutOfReach`:
/// the title and mark by why Life can't be reached, with since when beside the title (so the line under it stays
/// short at any text size), and Messaging's own words, where nothing waits to go (P6).
struct OutOfReachNotice: Equatable {
    let title: String
    let mark: Glyph.Mark
    /// Under the title in Messaging; the thread says what waits instead (`Notices`).
    let messagingWords: String

    static func of(_ reach: AskedAsk.Reach) -> OutOfReachNotice {
        switch reach {
        case .offline:
            OutOfReachNotice(
                title: PhoneCopy.offline, mark: .offline, messagingWords: PhoneCopy.connectToChangeChats)
        case .unknownPhone:
            OutOfReachNotice(
                title: "Your computer doesn’t know this \(DestinationCopy.phone)", mark: .mac,
                messagingWords:
                    "Chat changes are unavailable until your computer knows this \(DestinationCopy.phone) again")
        case .computerNotAnswering, .here:
            OutOfReachNotice(
                title: GlanceCopy.yourComputerIsnTAnswering, mark: .mac,
                messagingWords: "Chat changes are unavailable until your computer answers")
        }
    }

    /// The thread's title, then since when, on the chat rows' clock (the phone's locale; past today, their day):
    /// "You're offline · since 5:00 PM", "… · since Mon".
    func title(since: Date?, now: Date = Date()) -> String {
        self.since(since, now: now).map { "\(title) · \($0)" } ?? title
    }

    /// "since 5:00 PM", unbroken, that the connection toast sets beside the title in its own colour.
    func since(_ since: Date?, now: Date = Date()) -> String? {
        since.map { unbroken("since \(Self.time($0, now: now))") }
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
