import Foundation
import LifeAppWire

extension Setup {
    public var computerAnswer: String { "Start" }
    // MARK: - Step 1: this Mac

    /// Step 1's answer. Life opens at login by his `openAtLogin` setting, on by default, applied at every launch.
    public func begin() {
        advance()
    }

}
