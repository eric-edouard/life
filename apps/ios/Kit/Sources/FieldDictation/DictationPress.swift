import Foundation

/// One touch on a field's microphone: a tap starts a run and keeps it going (a tap on a run stops it), a hold talks
/// while held and stops on release, and a touch the system takes away drops the run it started. Pure: the field feeds
/// it the touch, `Dictation` does what it says.
public struct DictationPress: Equatable, Sendable {
    /// What the touch asks of the run.
    public enum Act: Equatable, Sendable { case start, stop, cancel }

    /// A touch still down this long is a hold.
    public static let holdAfter = 0.3

    /// Since when the finger is down (seconds on any one clock), and whether a run was going then; nil when up.
    private var down: (at: Double, wasRunning: Bool)?
    public private(set) var isHolding = false

    public init() {}

    public var isDown: Bool { down != nil }

    /// The finger went down; a run at rest starts at once (a hold talks from its first word).
    public mutating func press(at time: Double, isRunning: Bool) -> Act? {
        guard down == nil else { return nil }
        down = (time, isRunning)
        isHolding = false
        return isRunning ? nil : .start
    }

    /// Called once `holdAfter` has passed since the press at `since`: the touch is a hold if it is still that one.
    public mutating func held(since time: Double) {
        if down?.at == time { isHolding = true }
    }

    /// The finger is up.
    public mutating func release(at time: Double) -> Act? {
        guard let down else { return nil }
        let wasHold = isHolding || time - down.at >= Self.holdAfter
        reset()
        // A tap that started the run keeps it going; a tap on a run, or the end of a hold, stops it.
        return down.wasRunning || wasHold ? .stop : nil
    }

    /// The system took the touch (a scroll, an alert): the run it started is dropped, a run going or held stops.
    public mutating func takenAway() -> Act? {
        guard let down else { return nil }
        let wasHold = isHolding
        reset()
        return down.wasRunning || wasHold ? .stop : .cancel
    }

    private mutating func reset() {
        (down, isHolding) = (nil, false)
    }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.down?.at == rhs.down?.at && lhs.down?.wasRunning == rhs.down?.wasRunning
            && lhs.isHolding == rhs.isHolding
    }
}
