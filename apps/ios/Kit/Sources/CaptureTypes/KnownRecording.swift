import Foundation
import PendantProtocol

/// Recording on or off as the Pendant last confirmed, or a state it reported that the app doesn't know.
public enum KnownRecording: Equatable, Sendable {
    case recording
    case paused
    case unrecognized(UInt64)
}
