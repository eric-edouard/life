import Foundation
import Library
import Timeline

/// Opens a dictation quiet stretch on the pendant library so the pendant omits the live voice conversation,
/// and returns a closure that always closes and queues the exact recorded stretch.
enum LiveVoiceQuietStretch {
    nonisolated private static let capMillis: Int64 = 3_600_000  // 1 hour cap, trimmed to actual duration on close
    nonisolated private static let padMillis: Int64 = 2_000

    @MainActor
    static func open(
        library: LibraryStore?, onClosed: (@MainActor @Sendable () -> Void)? = nil
    ) async -> (@Sendable () async -> Void)? {
        guard let library else { return nil }
        let start = CaptureInstant(.now)
        let opened = ContinuousClock.now
        let cappedRange = start.advanced(by: -padMillis)..<start.advanced(by: capMillis + padMillis)
        do {
            try await library.setQuiet(.dictation, cappedRange, open: true)
        } catch {
            return nil
        }
        return {
            let elapsed = min(opened.duration(to: .now), .milliseconds(capMillis))
            let end = start.advanced(by: Int64(elapsed / .milliseconds(1)))
            let range = start.advanced(by: -padMillis)..<end.advanced(by: padMillis)
            do {
                try await library.closeDictation(range)
                await MainActor.run { onClosed?() }
            } catch {
                _ = report(error)
            }
        }
    }
}
