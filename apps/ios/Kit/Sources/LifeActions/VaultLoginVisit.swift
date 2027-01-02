import Foundation
import LifeWire

/// One owner check can open the list only on the visit and pairing that requested it.
public struct VaultLoginVisit: Sendable {
    public private(set) var checking: UUID?
    public private(set) var opened: UUID?
    private var pairing: PairedLife?

    public init() {}

    public mutating func begin(pairing: PairedLife?) {
        self.pairing = pairing
        opened = nil
        checking = UUID()
    }

    public func accepts(_ attempt: UUID, pairing: PairedLife?) -> Bool {
        checking == attempt && self.pairing == pairing
    }

    public mutating func open(_ attempt: UUID, pairing: PairedLife?) {
        guard accepts(attempt, pairing: pairing) else { return }
        checking = nil
        opened = attempt
    }

    public mutating func lock() {
        checking = nil
        opened = nil
        pairing = nil
    }
}
