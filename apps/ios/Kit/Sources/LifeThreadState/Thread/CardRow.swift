import Foundation
import LifeWire

/// A row of a list of asks: one ask by ref, or the one row every voice to name folds into (a voice never counts in the
/// badge); in an `items` block, also a matter by id.
public enum CardRow: Codable, Hashable, Sendable {
    case ask(String)
    case matter(String)
    case voices
    /// Two or more guessed people, confirmed one after the other (his pick of 5 Dec 2026).
    case people([String])

    /// `refs` as rows: every voice folded into one `voices` row and two or more guessed people into one `people` row,
    /// each where the first one stood; a ref `ask` lacks is kept (its row draws nothing until it reads).
    public static func rows(of refs: [String], ask: (String) -> RequestThreadItem?) -> [Self] {
        func group(_ ref: String) -> RequestForOwnerGroup? { ask(ref)?.requestForOwner?.group }
        // Only the open ones fold: a settled guess keeps its own row.
        let people = refs.filter { group($0) == .guessedPerson && ask($0)?.isAnswerable == true }
        return refs.reduce(into: []) { rows, ref in
            let row: Self =
                switch group(ref) {
                case .voice: .voices
                case .guessedPerson where people.count > 1 && people.contains(ref): .people(people)
                default: .ask(ref)
                }
            if !rows.contains(row) { rows.append(row) }
        }
    }

    /// An `items` block's refs as rows (`rows(of:)`), a ref that opens a whole matter (`LifeRefPage`) as a matter: an
    /// ending check's ref is its matter's id, so one the read holds stays an ask.
    public static func itemsRows(of refs: [String], ask: (String) -> RequestThreadItem?) -> [Self] {
        rows(of: refs, ask: ask).map { row in
            guard case .ask(let ref) = row, LifeRefPage(ref, hasHeldAsk: ask(ref) != nil) == .matter else { return row }
            return .matter(ref)
        }
    }
}

/// One labeled group inside Inbox's "Done, or still on?" section ("Looks done" before "Still open").
public struct InboxDoneGroup: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case looksDone
        case stillOpen
    }

    public let kind: Kind
    public let rows: [CardRow]

    public init(kind: Kind, rows: [CardRow]) {
        self.kind = kind
        self.rows = rows
    }

    /// Splits "Done, or still on?" rows into "Looks done" (`isEnding == true`) and "Still open".
    public static func groups(of rows: [CardRow], isEnding: (String) -> Bool) -> [Self] {
        var looksDone: [CardRow] = []
        var stillOpen: [CardRow] = []
        for row in rows {
            if case .ask(let ref) = row, isEnding(ref) {
                looksDone.append(row)
            } else {
                stillOpen.append(row)
            }
        }
        var groups: [Self] = []
        if !looksDone.isEmpty { groups.append(Self(kind: .looksDone, rows: looksDone)) }
        if !stillOpen.isEmpty { groups.append(Self(kind: .stillOpen, rows: stillOpen)) }
        return groups
    }
}
