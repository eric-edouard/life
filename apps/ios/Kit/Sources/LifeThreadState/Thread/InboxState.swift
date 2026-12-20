import Foundation
import LifeWire

/// Live Inbox sections derived from `ThreadRead.opening`, retaining rows that settled during this visit so the owner
/// always keeps a path back to Undo, Rate, or inspect a just-answered card.
public struct InboxState: Equatable, Sendable {
    public struct Part: Equatable, Sendable {
        public let part: OpeningPart
        public let says: String
        public let rows: [CardRow]

        public init(part: OpeningPart, says: String, rows: [CardRow]) {
            self.part = part
            self.says = says
            self.rows = rows
        }
    }

    public private(set) var parts: [Part] = []

    public init() {
        // Empty initial state.
    }

    /// Merges the latest `ThreadRead.opening` while retaining previously shown `.ask` rows that settled during this
    /// visit (so they stay tappable for Undo/Rate). New open asks appear immediately in their live order.
    public mutating func apply(_ read: ThreadRead, lookup: (String) -> RequestThreadItem?) {
        guard let opening = read.opening else { return }
        let priorByPart = Dictionary(uniqueKeysWithValues: parts.map { ($0.part, $0) })
        let liveByPart = Dictionary(uniqueKeysWithValues: opening.parts.map { ($0.part, $0) })
        let order: [OpeningPart] = [.now, .questions, .done]

        var merged: [Part] = []
        var placedRefs: Set<String> = []

        // First collect all live open refs so a row that moved between parts never duplicates.
        var liveRowsByPart: [OpeningPart: [CardRow]] = [:]
        for kind in order {
            guard let live = liveByPart[kind] else { continue }
            let openRefs = live.refs.filter { lookup($0)?.isAnswerable == true }
            let rows = CardRow.rows(of: openRefs, ask: lookup)
            liveRowsByPart[kind] = rows
            for row in rows {
                if case .ask(let ref) = row { placedRefs.insert(ref) }
                if case .people(let refs) = row { placedRefs.formUnion(refs) }
            }
        }

        for kind in order {
            let live = liveByPart[kind]
            let prior = priorByPart[kind]
            var rows = liveRowsByPart[kind] ?? []

            // Retain recently settled rows from this visit so the owner can still reopen them for Undo or Rate.
            if let prior {
                for row in prior.rows {
                    switch row {
                    case .ask(let ref):
                        guard !placedRefs.contains(ref),
                            let item = lookup(ref),
                            !item.isAnswerable
                        else { continue }
                        rows.append(.ask(ref))
                        placedRefs.insert(ref)
                    case .people(let refs):
                        for ref in refs {
                            guard !placedRefs.contains(ref),
                                let item = lookup(ref),
                                !item.isAnswerable
                            else { continue }
                            rows.append(.ask(ref))
                            placedRefs.insert(ref)
                        }
                    case .voices, .matter:
                        break
                    }
                }
            }

            if !rows.isEmpty {
                let says = live?.says ?? prior?.says ?? ""
                merged.append(Part(part: kind, says: says, rows: rows))
            }
        }
        parts = merged
    }

    /// Drops finished settled rows on an explicit pull-to-refresh while retaining any settled card that still offers
    /// Undo or an unrated "How am I doing?" prompt so the owner never loses access to actionable post-answer controls.
    public mutating func clearSettled(from read: ThreadRead, lookup: (String) -> RequestThreadItem?) {
        parts = parts.compactMap { part in
            let kept = part.rows.filter { row in
                guard case .ask(let ref) = row, let item = lookup(ref) else { return false }
                return Self.isActionableSettled(item)
            }
            return kept.isEmpty ? nil : Part(part: part.part, says: part.says, rows: kept)
        }
        apply(read, lookup: lookup)
    }

    private static func isActionableSettled(_ item: RequestThreadItem) -> Bool {
        guard !item.isAnswerable else { return false }
        if item.closed?.undo != nil { return true }
        if let rate = item.closed?.rate, rate.mark == nil { return true }
        return false
    }
}
