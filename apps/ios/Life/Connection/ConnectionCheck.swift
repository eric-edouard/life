import LifeWire
import MacLink
import ServerAPI
import SwiftUI

/// The two connections a phone has, and the words each one is checked and paired with.
enum Connection: Hashable, Identifiable {
    case life, server

    var id: Self { self }
    var name: String { self == .life ? GlanceCopy.life : "Voice service" }
    /// Who answers, as a line says it.
    fileprivate var answerer: String { self == .life ? "Your computer" : "The server" }
}

/// How far a pairing has got: asking the other side to accept this phone, then reading with it (its open requests).
enum PairStep { case accepting, reading }

/// What a connection's reads found, worked out from its state after they ran. Never stored: the page, the Settings row
/// and Diagnostics all read the same state.
enum CheckOutcome: Equatable {
    case works, unreachable, notPaired
    /// It answered, but what it read did not decode.
    case unreadable(String)

    /// How the connection reads everywhere; `checking` only while nothing has been read yet.
    func link(hasRead: Bool) -> LinkState {
        switch self {
        case .works: hasRead ? .works : .checking
        case .unreachable, .unreadable: .noAnswer
        case .notPaired: .notPaired
        }
    }
}

extension LifeStore {
    var outcome: CheckOutcome {
        guard isPaired else { return .notPaired }
        if reachability.isUnknownPhone { return .notPaired }
        return switch cards.read.phase {
        case .unreachable: .unreachable
        case .notPaired: .notPaired
        case .failed(let reason): .unreadable(reason)
        case .idle, .loading, .loaded: .works
        }
    }
}

extension SyncStore {
    var link: LinkState { outcome.link(hasRead: feed.pulledAt != nil) }

    var outcome: CheckOutcome {
        switch summary.state {
        case .notPaired: .notPaired
        case .offline: .unreachable
        case .uploading, .editsWaiting, .upToDate: .works
        }
    }
}

/// The lines a check shows and the reason under a failed one: all the words, none of the state.
enum ConnectionCheck {
    /// Answers, knows this phone, and for Life reads: the first line a failure reaches is the one that fails, the rest wait.
    static func lines(_ connection: Connection, _ outcome: CheckOutcome?) -> [CheckLine] {
        let words =
            ["\(connection.answerer) answers", "It knows this \(DestinationCopy.phone)"]
            + (connection == .life ? [GlanceCopy.yourThreadIsReady] : [])
        let failedAt: Int? =
            switch outcome {
            case .unreachable: 0
            case .notPaired: 1
            case .unreadable: 2
            case .works, nil: nil
            }
        return CheckLine.lines(
            connection.id, words, passed: failedAt ?? (outcome == nil ? 0 : words.count), failedAt: failedAt,
            isRunning: outcome == nil)
    }

    static func reason(_ connection: Connection, _ outcome: CheckOutcome) -> String? {
        switch outcome {
        case .works: nil
        case .unreachable:
            connection == .life
                ? "Your computer did not answer. It may be asleep or offline."
                : "The server did not answer. Audio waits on this \(DestinationCopy.phone)."
        case .notPaired:
            connection == .life
                ? "Your computer doesn’t know this \(DestinationCopy.phone) right now. Life keeps trying. If this stays, or you removed this \(DestinationCopy.phone), pair again."
                : "Your computer doesn’t know this \(DestinationCopy.phone) right now. Life keeps trying. If this stays, or you removed this \(DestinationCopy.phone), pair again. Recordings wait on this \(DestinationCopy.phone)."
        case .unreadable(let reason): reason
        }
    }

    /// What a pairing that failed says, and whether it was the link itself that failed (its first line, not the server refusing it).
    static func failure(_ error: any Error) -> (reason: String, isLink: Bool) {
        switch error {
        case MCPError.wrongCode:
            ("This code has expired. On your computer, open Life and click Pair an app for a fresh code.", true)
        case is MacDidNotPairThisPhone:
            ("Your computer did not pair this \(DestinationCopy.phone). Make a new link on your computer.", false)
        case ServerClient.ClientError.server(401, _, _):
            ("The server did not accept this link’s token. Make a new one on your computer.", false)
        case ServerClient.ClientError.server(let status, _, _) where [502, 503, 504, 530].contains(status):
            ("Your computer’s voice service isn’t ready yet. Try again in a moment.", false)
        case is Pairing.NotKept: ("This \(DestinationCopy.device) could not keep the pairing.", false)
        case is ServerClient.ClientError, is URLError: (SyncStore.sentence(error), false)
        default: (MCPError.of(error).reason, false)
        }
    }
}
