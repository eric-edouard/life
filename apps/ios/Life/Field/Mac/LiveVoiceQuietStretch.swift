import Foundation
import Library

/// The Mac app has no pendant, so playback quiet ranges are a no-op.
@MainActor
final class LiveVoiceQuietStretch {
    init(library: LibraryStore?, onPiece: (@MainActor (Date, Date) async -> Void)? = nil) {}
    func setPlaying(_ playing: Bool) {}
}
