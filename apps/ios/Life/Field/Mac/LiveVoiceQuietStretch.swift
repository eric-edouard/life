import Foundation
import Library

/// The Mac app has no pendant, so no quiet stretch is needed.
enum LiveVoiceQuietStretch {
    @MainActor
    static func open(
        library: LibraryStore?, onClosed: (@MainActor @Sendable () -> Void)? = nil
    ) async -> (@Sendable () async -> Void)? {
        nil
    }
}
