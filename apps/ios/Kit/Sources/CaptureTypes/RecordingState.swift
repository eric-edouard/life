import Foundation
import PendantProtocol

public enum RecordingIntent: String, Sendable, Codable, Hashable {
    case pause
    case resume
}

public enum RecordingFailure: Sendable, Equatable, Hashable {
    /// The Pendant answered the command with an error.
    case rejected(RecordingIntent, String)
    /// No telemetry confirmed the change in time. The device may or may not have changed.
    case unconfirmed(RecordingIntent)
}

/// Whether recording is on: the owner's and the firmware's choice, not the sound detector's. "Recording" includes the
/// detector waiting in silence with the microphones on; "paused" is idle mode with the microphones off. Confirmed
/// states come only from the Pendant's own evidence, never from a successful Bluetooth write.
public enum RecordingState: Sendable, Equatable {
    case unknown
    case recording(confirmedAt: Date)
    case paused(confirmedAt: Date)
    case pauseRequested(pendingSince: Date)
    case resumeRequested(pendingSince: Date)
    case failed(RecordingFailure, at: Date)
}
