import AVFAudio
import AudioPipeline
import LifeUI
import SwiftUI

/// Hears one sample, or stops it; a sample on its way spins, and a tap still stops it.
struct SamplePlayButton: View {
    let name: String
    let isPlaying: Bool
    let isLoading: Bool
    var tint = Palette.fg
    let tap: () -> Void

    var body: some View {
        Button {
            Haptics.play(.light)
            tap()
        } label: {
            Group {
                if isLoading {
                    Spinner(size: .small)
                } else {
                    Glyph(isPlaying ? .stop : .play, size: isPlaying ? 14 : 18)
                        .id(isPlaying)
                        .transition(Motion.fade)
                }
            }
            .foregroundStyle(isPlaying ? tint : Palette.fg)
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .glassEffect(.control.interactive(), in: .circle)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isPlaying ? "Stop \(name)" : "Play \(name)")
    }
}

/// Plays one short sample (a voice, a notification sound) at a time under `AudioSessionOwner.shared` `.playback`.
@MainActor @Observable
final class SamplePlayer: NSObject, AVAudioPlayerDelegate {
    private(set) var playingID: String?
    private(set) var isLoading = false
    @ObservationIgnored private var audioPlayer: AVAudioPlayer?
    @ObservationIgnored private var lease: AudioSessionOwner.Lease?
    @ObservationIgnored private var fetchTask: Task<Void, Never>?

    func play(
        id: String,
        fetch: @escaping () async throws -> Data,
        onFailure: @escaping @MainActor () -> Void
    ) {
        stop()
        playingID = id
        isLoading = true
        fetchTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let data = try await fetch()
                guard !Task.isCancelled, self.playingID == id else { return }
                guard !data.isEmpty else {
                    self.stop()
                    onFailure()
                    return
                }
                let lease = try await AudioSessionOwner.shared.takeAsync(.playback) { [weak self] in
                    self?.stop()
                }
                guard !Task.isCancelled, self.playingID == id else {
                    await AudioSessionOwner.shared.releaseAsync(lease)
                    return
                }
                self.lease = lease
                let player = try AVAudioPlayer(data: data)
                player.delegate = self
                self.audioPlayer = player
                player.play()
                self.isLoading = false
            } catch {
                if !Task.isCancelled, self.playingID == id {
                    self.stop()
                    onFailure()
                }
            }
        }
    }

    func stop() {
        fetchTask?.cancel()
        fetchTask = nil
        audioPlayer?.stop()
        audioPlayer = nil
        playingID = nil
        isLoading = false
        if let activeLease = lease {
            lease = nil
            Task { await AudioSessionOwner.shared.releaseAsync(activeLease) }
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let ended = ObjectIdentifier(player)
        Task { @MainActor [weak self] in
            // Another sample may have taken its place since.
            guard let self, let current = self.audioPlayer, ObjectIdentifier(current) == ended else { return }
            self.stop()
        }
    }
}
