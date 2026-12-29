import AVFAudio
import AudioPipeline
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Voice picker opened by a `voice` control row: hero wave animates while a sample plays,
/// one sample plays at a time, and a tick marks the chosen voice.
struct PluginVoicePage: View {
    let pluginID: String
    let settingKey: String

    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var isLoading = false
    @State private var failure: String?
    @State private var player = VoiceSamplePlayer()

    private var voices: [LiveVoiceVoice] { life.liveVoiceVoices }

    private var plugin: SettingsView.PluginSummary? {
        settings.value?.plugins.first { $0.id == pluginID }
    }

    private var setting: Setting? {
        settings.value?.setting(settingKey)
    }

    private var selectedVoiceID: String? {
        setting?.value.text
    }

    private var accent: Color {
        ProductTile.accentColor(plugin?.appearance?.accent) ?? Palette.ai
    }

    var body: some View {
        PicturePage(title: "Voice") {
            ZStack {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius)
                    .fill(accent.opacity(Metrics.Opacity.well))
                PluginHeroWave(accent: accent, isAnimating: player.playingVoiceID != nil)
            }
            .frame(maxWidth: .infinity)
            .frame(height: PluginHeroWave.heroHeight)
            .accessibilityHidden(true)
        } choices: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let failure {
                    Text(failure)
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, Metrics.Spacing.s)
                }
                if isLoading && voices.isEmpty {
                    Spinner(size: .regular)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, Metrics.Spacing.l)
                } else {
                    ForEach(voices) { voice in
                        voiceRow(voice)
                    }
                }
            }
        }
        .task {
            await loadVoices()
        }
        .onDisappear {
            player.stop()
        }
    }

    private func voiceRow(_ voice: LiveVoiceVoice) -> some View {
        let isSelected = selectedVoiceID?.lowercased() == voice.id.lowercased()
        let isPlaying = player.playingVoiceID == voice.id
        return HStack(spacing: Metrics.Spacing.m) {
            Button {
                Haptics.play(.light)
                togglePlay(voice)
            } label: {
                Glyph(isPlaying ? .stop : .play, size: isPlaying ? 14 : 18)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                    .glassEffect(Glass.bar.interactive(), in: .circle)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isPlaying ? "Stop \(voice.name)" : "Play \(voice.name)")

            Button {
                Haptics.play(.light)
                select(voice)
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        Text(voice.name)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                        if let detail = voice.detail, !detail.isEmpty {
                            Text(detail)
                                .font(.meta)
                                .foregroundStyle(Palette.muted)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if isSelected {
                        Glyph(.tick, size: 18)
                            .foregroundStyle(accent)
                            .accessibilityLabel("Selected")
                    }
                }
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(AID.settingsPluginVoice(voice.id))
        }
    }

    private func loadVoices() async {
        isLoading = voices.isEmpty
        defer { isLoading = false }
        do {
            _ = try await life.refreshLiveVoiceVoices()
        } catch {
            if voices.isEmpty {
                failure = "Could not load voices."
            }
        }
    }

    private func togglePlay(_ voice: LiveVoiceVoice) {
        if player.playingVoiceID == voice.id {
            player.stop()
            return
        }
        failure = nil
        player.play(
            voiceID: voice.id,
            fetch: { try await life.readLiveVoiceSample(voiceId: voice.id) },
            onFailure: { failure = "Could not play this voice." }
        )
    }

    private func select(_ voice: LiveVoiceVoice) {
        if let setting {
            Task {
                let result = await life.changeSetting(setting, to: .string(voice.id), confirmed: false)
                if let refusal = result.refusal {
                    failure = refusal
                }
            }
        }
        togglePlay(voice)
    }
}

/// Plays one voice WAV sample at a time under `AudioSessionOwner.shared` `.playback`.
@MainActor @Observable
private final class VoiceSamplePlayer: NSObject, AVAudioPlayerDelegate {
    private(set) var playingVoiceID: String?
    @ObservationIgnored private var audioPlayer: AVAudioPlayer?
    @ObservationIgnored private var lease: AudioSessionOwner.Lease?
    @ObservationIgnored private var fetchTask: Task<Void, Never>?

    func play(
        voiceID: String,
        fetch: @escaping () async throws -> Data,
        onFailure: @escaping @MainActor () -> Void
    ) {
        stop()
        playingVoiceID = voiceID
        fetchTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let data = try await fetch()
                guard !Task.isCancelled, self.playingVoiceID == voiceID else { return }
                guard !data.isEmpty else {
                    self.stop()
                    onFailure()
                    return
                }
                let lease = try await AudioSessionOwner.shared.takeAsync(.playback) { [weak self] in
                    self?.stop()
                }
                guard !Task.isCancelled, self.playingVoiceID == voiceID else {
                    await AudioSessionOwner.shared.releaseAsync(lease)
                    return
                }
                self.lease = lease
                let player = try AVAudioPlayer(data: data)
                player.delegate = self
                self.audioPlayer = player
                player.play()
            } catch {
                if !Task.isCancelled, self.playingVoiceID == voiceID {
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
        playingVoiceID = nil
        if let activeLease = lease {
            lease = nil
            Task { await AudioSessionOwner.shared.releaseAsync(activeLease) }
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            self?.stop()
        }
    }
}
