import Foundation
import Timeline

/// Both devices decide before either the recording or the live ask gets an id.
struct PressSequence {
    private var last: CaptureInstant?

    mutating func take(at: CaptureInstant, paused: Bool) -> ShortPress? {
        if let last, at.millis - last.millis < 3_000 { return nil }
        defer { last = at }
        return ShortPress(id: UUID().uuidString.lowercased(), at: at, isPausedAtPress: paused, previous: last)
    }
}
