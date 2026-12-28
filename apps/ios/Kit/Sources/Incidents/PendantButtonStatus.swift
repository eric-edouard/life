/// The mark reports recording or a live wake, never the health of the integration.
public enum PendantButtonStatus: Equatable, Sendable {
    case listening, recording, idle, unknown

    public init(isRecording: Bool?, isListening: Bool) {
        if isListening {
            self = .listening
        } else if let isRecording {
            self = isRecording ? .recording : .idle
        } else {
            self = .unknown
        }
    }

    public var accessibilityLabel: String {
        switch self {
        case .listening: "Pendant, listening to Hey Life"
        case .recording: "Pendant, recording"
        case .idle: "Pendant, not recording"
        case .unknown: "Pendant, recording status unknown"
        }
    }
}
