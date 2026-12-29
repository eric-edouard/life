import AVFAudio
import AudioPipeline
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Voice picker opened by a `voice` control row: language picker on top, horizontal filter chips
/// (gender, pitch, accent place), and a lazy list of up to 2,150 voices with one-at-a-time preview playback.
struct PluginVoicePage: View {
    let pluginID: String
    let settingKey: String
    #if DEBUG
        var demoInitialFilter: LiveVoiceFilter? = nil
        var demoOpenLanguages = false
    #endif

    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LiveVoiceVoices.self) private var voices
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var isLoading = false
    @State private var failure: String?
    @State private var player = VoiceSamplePlayer()
    @State private var filter = LiveVoiceFilter()
    @State private var hasInitializedLanguage = false
    @State private var filteredVoices: [LiveVoiceVoice] = []
    @State private var languageGroups: [LiveVoiceCatalog.LanguageGroup] = []
    @State private var availablePlaces: [String] = []
    @State private var isShowingLanguages = false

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
        SettingsPageScaffold(title: "Voice", ask: .home) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if let failure {
                    Text(failure)
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if isLoading && voices.all.isEmpty {
                    Spinner(size: .regular)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, Metrics.Spacing.xl)
                } else if !voices.all.isEmpty {
                    languageButton
                    filterChipsRow
                    voiceListContent
                }
            }
        }
        .sheet(isPresented: $isShowingLanguages) {
            VoiceLanguageSheet(
                groups: languageGroups,
                selectedCode: filter.language,
                accent: accent
            ) { code in
                filter.setLanguage(code)
            }
        }
        .task {
            await loadVoices()
        }
        .onChange(of: voices.all) { _, _ in
            syncCatalog()
        }
        .onChange(of: filter) { _, _ in
            recomputeFiltered()
        }
        .onDisappear {
            player.stop()
        }
    }

    private var languageButton: some View {
        let name = LiveVoiceCatalog.languageName(for: filter.language, locale: locale)
        let countText = LiveVoiceCatalog.countLabel(filteredVoices.count)
        return Button {
            Haptics.play(.light)
            isShowingLanguages = true
        } label: {
            Group {
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(name)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: Metrics.Spacing.s) {
                            Text(countText)
                                .font(.body15)
                                .foregroundStyle(Palette.muted)
                            Spacer(minLength: 0)
                            Glyph(.fold, size: 16)
                                .rotationEffect(.degrees(180))
                                .foregroundStyle(Palette.muted)
                                .accessibilityHidden(true)
                        }
                    }
                } else {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(name)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: Metrics.Spacing.s)
                        Text(countText)
                            .font(.body15)
                            .foregroundStyle(Palette.muted)
                            .fixedSize()
                        Glyph(.fold, size: 16)
                            .rotationEffect(.degrees(180))
                            .foregroundStyle(Palette.muted)
                            .accessibilityHidden(true)
                    }
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.content)
            .frame(maxWidth: .infinity, minHeight: Metrics.Settings.row, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityLabel("\(name), \(countText)")
        .accessibilityHint("Choose a language")
    }

    private var filterChipsRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Metrics.Spacing.s) {
                filterChip("Women", isSelected: filter.gender == .female) {
                    filter.toggleGender(.female)
                }
                filterChip("Men", isSelected: filter.gender == .male) {
                    filter.toggleGender(.male)
                }
                filterChip("Low pitch", isSelected: filter.pitch == .low) {
                    filter.togglePitch(.low)
                }
                filterChip("Medium pitch", isSelected: filter.pitch == .medium) {
                    filter.togglePitch(.medium)
                }
                filterChip("High pitch", isSelected: filter.pitch == .high) {
                    filter.togglePitch(.high)
                }
                ForEach(availablePlaces, id: \.self) { place in
                    filterChip(place, isSelected: filter.place == place) {
                        filter.togglePlace(place)
                    }
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.optical)
        }
        .padding(.horizontal, -Metrics.gutter)
    }

    private func filterChip(_ title: String, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.play(.light)
            action()
        } label: {
            Text(title)
                .font(isSelected ? .lineStrong : .line)
                .foregroundStyle(isSelected ? Palette.fg : Palette.muted)
                .fixedSize()
                .padding(.horizontal, Metrics.Spacing.content)
                .frame(minHeight: Metrics.Search.chip)
                .background(
                    Capsule().fill(isSelected ? accent.opacity(0.24) : Palette.tile)
                )
                .contentShape(.capsule)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    @ViewBuilder private var voiceListContent: some View {
        if filteredVoices.isEmpty {
            VStack(spacing: Metrics.Spacing.m) {
                Text(LiveVoiceCatalog.emptyMessage(forLanguage: filter.language, locale: locale))
                    .font(.titleLight)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if filter.hasSecondaryFilters {
                    Button("Clear filters") {
                        Haptics.play(.light)
                        filter.clearSecondary()
                    }
                    .buttonStyle(.pill(.quiet, size: .row))
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xxl)
        } else {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(filteredVoices) { voice in
                    VoicePickerRow(
                        voice: voice,
                        isSelected: selectedVoiceID?.lowercased() == voice.id.lowercased(),
                        isPlaying: player.playingVoiceID == voice.id,
                        accent: accent,
                        onPlayToggle: { togglePlay(voice) },
                        onSelect: { select(voice) }
                    )
                }
            }
        }
    }

    private func syncCatalog() {
        guard !voices.all.isEmpty else {
            languageGroups = []
            availablePlaces = []
            filteredVoices = []
            return
        }
        if !hasInitializedLanguage {
            hasInitializedLanguage = true
            #if DEBUG
                if let demoInitialFilter {
                    filter = demoInitialFilter
                } else {
                    filter.language = LiveVoiceCatalog.initialLanguage(
                        in: voices.all,
                        selectedVoiceID: selectedVoiceID,
                        preferredLanguages: Locale.preferredLanguages,
                        locale: locale
                    )
                }
                if demoOpenLanguages {
                    isShowingLanguages = true
                }
            #else
                filter.language = LiveVoiceCatalog.initialLanguage(
                    in: voices.all,
                    selectedVoiceID: selectedVoiceID,
                    preferredLanguages: Locale.preferredLanguages,
                    locale: locale
                )
            #endif
        }
        languageGroups = LiveVoiceCatalog.languageGroups(
            in: voices.all,
            preferredLanguages: Locale.preferredLanguages,
            locale: locale
        )
        recomputeFiltered()
    }

    private func recomputeFiltered() {
        availablePlaces = LiveVoiceCatalog.places(in: voices.all, forLanguage: filter.language)
        if let activePlace = filter.place, !availablePlaces.contains(activePlace) {
            filter.place = nil
            return
        }
        filteredVoices = LiveVoiceCatalog.filter(voices.all, by: filter)
    }

    private func loadVoices() async {
        if !voices.all.isEmpty {
            syncCatalog()
        }
        isLoading = voices.all.isEmpty
        defer { isLoading = false }
        do {
            try await voices.refresh()
            syncCatalog()
        } catch {
            if voices.all.isEmpty {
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
            fetch: { try await voices.sample(of: voice.id) },
            onFailure: { failure = "Could not play this voice." }
        )
    }

    private func select(_ voice: LiveVoiceVoice) {
        if let setting {
            Task {
                let result = await actions.changeSetting(setting, to: .string(voice.id), confirmed: false)
                if let refusal = result.refusal {
                    failure = refusal
                }
            }
        }
        togglePlay(voice)
    }
}

/// Extracted row subview so SwiftUI diffs individual rows without invalidating all 2,150 items on play/select.
private struct VoicePickerRow: View {
    let voice: LiveVoiceVoice
    let isSelected: Bool
    let isPlaying: Bool
    let accent: Color
    let onPlayToggle: () -> Void
    let onSelect: () -> Void

    var body: some View {
        let subtitle = LiveVoiceCatalog.subtitle(for: voice)
        HStack(spacing: Metrics.Spacing.m) {
            Button {
                Haptics.play(.light)
                onPlayToggle()
            } label: {
                Glyph(isPlaying ? .stop : .play, size: isPlaying ? 14 : 18)
                    .foregroundStyle(isPlaying ? accent : Palette.fg)
                    .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                    .glassEffect(Glass.bar.interactive(), in: .circle)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isPlaying ? "Stop \(voice.name)" : "Play \(voice.name)")

            Button {
                Haptics.play(.light)
                onSelect()
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(voice.name)
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if let subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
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
}

/// Language picker sheet for `PluginVoicePage`: "Any language" first, then the phone's own languages, then the rest by name.
private struct VoiceLanguageSheet: View {
    let groups: [LiveVoiceCatalog.LanguageGroup]
    let selectedCode: String?
    let accent: Color
    let onSelect: (String?) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(groups) { group in
                        let isSelected = group.code == selectedCode
                        Button {
                            Haptics.play(.light)
                            onSelect(group.code)
                            dismiss()
                        } label: {
                            HStack(spacing: Metrics.Spacing.m) {
                                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                                    Text(group.name)
                                        .font(.rowTitle)
                                        .foregroundStyle(Palette.fg)
                                        .fixedSize(horizontal: false, vertical: true)
                                    if let subtitle = group.subtitle, !subtitle.isEmpty {
                                        Text(subtitle)
                                            .font(.line)
                                            .foregroundStyle(Palette.muted)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)

                                Text("\(group.count)")
                                    .font(.body15)
                                    .foregroundStyle(Palette.muted)
                                    .fixedSize()

                                if isSelected {
                                    Glyph(.tick, size: 16)
                                        .foregroundStyle(accent)
                                        .accessibilityLabel("Selected")
                                }
                            }
                            .frame(minHeight: Metrics.Settings.row)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.s)
            }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .background(Palette.bg.ignoresSafeArea())
            .navigationTitle("Language")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        dismiss()
                    } label: {
                        Glyph(.close, size: Metrics.Spacing.l)
                    }
                    .accessibilityLabel("Close")
                }
            }
        }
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
