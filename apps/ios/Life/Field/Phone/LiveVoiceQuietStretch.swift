import AVFAudio
import AudioPipeline
import Foundation
import Library
import Timeline

/// Reserves `.playback` quiet ranges ONLY while Life's voice is actually playing out loud,
/// through the existing playback quiet-range path (so the pendant keeps the owner's own words).
@MainActor
final class LiveVoiceQuietStretch {
    private let library: LibraryStore?
    private let onPiece: (@MainActor (Date, Date) async -> Void)?
    private var quiet = PlaybackQuiet()
    private var refreshTask: Task<Void, Never>?
    private var saveTask: Task<Void, Never>?
    private var isPlaying = false

    init(library: LibraryStore?, onPiece: (@MainActor (Date, Date) async -> Void)? = nil) {
        self.library = library
        self.onPiece = onPiece
    }

    func setPlaying(_ playing: Bool) {
        isPlaying = playing
        update()
    }

    private func update() {
        let now = CaptureInstant(.now)
        let outLoud = PlaybackQuiet.isOutLoud(
            AVAudioSession.sharedInstance().currentRoute.outputs.map { ($0.portType.rawValue, $0.portName) })
        guard let update = quiet.update(outLoud: outLoud, isPlaying: isPlaying, isSpeaking: false, at: now) else {
            return
        }
        switch update.change {
        case .opened:
            refreshTask?.cancel()
            refreshTask = Task { [weak self] in
                while !Task.isCancelled {
                    do {
                        try await Task.sleep(for: .milliseconds(PlaybackQuiet.refreshMillis))
                    } catch {
                        return
                    }
                    if !Task.isCancelled { self?.update() }
                }
            }
        case .closed:
            refreshTask?.cancel()
            refreshTask = nil
        case .extended:
            break
        }
        guard let library else { return }
        let previous = saveTask
        let onPiece = self.onPiece
        let span = update.span
        let isClosed = update.change == .closed
        saveTask = Task {
            await previous?.value
            do {
                try await library.setQuiet(.playback, span)
            } catch {
                _ = report(error)
            }
            guard isClosed, let onPiece else { return }
            for piece in Self.pieces(of: span) {
                await onPiece(piece.lowerBound.date, piece.upperBound.date)
            }
        }
    }

    nonisolated private static func pieces(of span: Range<CaptureInstant>) -> [Range<CaptureInstant>] {
        stride(from: span.lowerBound.millis, to: span.upperBound.millis, by: 600_000).map {
            CaptureInstant(millis: $0)..<CaptureInstant(millis: min($0 + 600_000, span.upperBound.millis))
        }
    }
}
