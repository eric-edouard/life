import Foundation
import Wire

/// Outcome of one serialized read pass in `ReadFlights.runChecked`.
public enum ReadOutcome: Sendable, Equatable {
    case succeeded
    case unreachable
    case failed(String)
    case stalePairing

    /// Maps an `MCPError` to its retryable connectivity vs terminal failure outcome: both `.unreachable` (Mac down)
    /// and `.offline` (iPhone has no internet) are connectivity failures that retry automatically on reconnect.
    public static func of(_ error: MCPError) -> ReadOutcome {
        switch error {
        case .unreachable, .offline: .unreachable
        default: .failed(error.readReason)
        }
    }
}
