import Foundation
import LifeWire

public struct PushedCards {
    private var held: [(ask: RequestThreadItem, at: Date)] = []
    /// Held or watched refs that an authoritative thread read asked after their tap confirmed are no longer open.
    public private(set) var withdrawn: Set<String> = []
    /// Latest authoritative whole-thread reconciliation (`asked` timestamp and the ask refs it contained), so a slower
    /// targeted lookup started earlier cannot reopen a card that newer read already confirmed absent.
    private var lastReconciled: (asked: Date, refs: Set<String>)?

    public init() {}
    public var cards: [RequestThreadItem] { held.map(\.ask) }

    /// Holds `ask` from a notification lookup started at `at`. Returns `false` and marks `ask.ref` withdrawn if an
    /// authoritative thread read asked at or after `at` already reconciled without `ask.ref`.
    @discardableResult
    public mutating func hold(_ ask: RequestThreadItem, at: Date) -> Bool {
        if let existing = held.first(where: { $0.ask.ref == ask.ref }), at < existing.at {
            return true
        }
        if let lastReconciled, !(lastReconciled.asked < at), !lastReconciled.refs.contains(ask.ref) {
            withdrawn.insert(ask.ref)
            return false
        }
        withdrawn.remove(ask.ref)
        held.removeAll { $0.ask.ref == ask.ref }
        held.append((ask, at))
        return true
    }

    public mutating func pruneWithdrawn(keeping activeRefs: Set<String>) {
        withdrawn = withdrawn.intersection(activeRefs)
    }

    public mutating func reconcile(
        _ read: ThreadRead, asked: Date, scroll: inout ThreadScroll, watching: [String] = []
    ) {
        if lastReconciled.map({ !(asked < $0.asked) }) ?? true {
            lastReconciled = (asked: asked, refs: Set(read.cards.map(\.ref)))
        }
        withdrawn = withdrawn.filter { read.ask($0) == nil }
        for item in held where !(asked < item.at) && read.ask(item.ask.ref) == nil {
            withdrawn.insert(item.ask.ref)
        }
        if case .focus(let ref) = scroll.target,
            held.contains(where: { $0.ask.ref == ref && !(asked < $0.at) }), read.ask(ref) == nil
        {
            scroll.go(.resumeFollowing)
        }
        held.removeAll { !(asked < $0.at) }
        for ref in watching where read.ask(ref) == nil && !held.contains(where: { $0.ask.ref == ref }) {
            withdrawn.insert(ref)
        }
    }
}
