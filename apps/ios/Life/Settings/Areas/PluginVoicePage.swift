import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Voice picker opened by a `voice` control row: language picker on top when its voices name languages, the filter chips
/// that find something (gender, pitch, accent place), and a lazy list of up to 2,150 voices with one-at-a-time preview playback.
struct PluginVoicePage: View {
    private static let noVoices = "Could not load voices."

    let pluginID: String
    let settingKey: String
    #if DEBUG
        var demoInitialFilter: LiveVoiceFilter? = nil
        var demoOpenLanguages = false
        @State private var hasOpenedDemoLanguages = false
    #endif

    @Environment(LifeSettingsActions.self) private var actions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LiveVoiceVoices.self) private var voices
    @Environment(LiveVoiceSession.self) private var talk: LiveVoiceSession?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var isLoading = true
    /// The list had to be read before it could draw: its parts rise in after the spinner.
    @State private var didLoad = false
    @State private var failure: String?
    /// The voice he just tapped, ticked at once while Life saves it.
    @State private var picked: String?
    @State private var player = SamplePlayer()
    @State private var filter = LiveVoiceFilter()
    @State private var hasInitializedLanguage = false
    @State private var filteredVoices: [LiveVoiceVoice] = []
    @State private var languageGroups: [LiveVoiceCatalog.LanguageGroup] = []
    @State private var genders: [LiveVoiceVoice.Gender] = []
    @State private var pitches: [LiveVoiceVoice.Pitch] = []
    @State private var availablePlaces: [String] = []

    private var plugin: SettingsView.PluginSummary? {
        settings.value?.plugins.first { $0.id == pluginID }
    }

    private var setting: Setting? {
        settings.value?.setting(settingKey)
    }

    private var selectedVoiceID: String? {
        picked ?? setting?.value.text
    }

    private var accent: Color {
        ProductTile.accentColor(plugin?.appearance?.accent) ?? Palette.ai
    }

    var body: some View {
        SettingsPageScaffold(title: "Voice", ask: .home) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if !voices.all.isEmpty {
                    if let failure {
                        Text(failure)
                            .font(.line)
                            .foregroundStyle(Palette.flag)
                            .fixedSize(horizontal: false, vertical: true)
                            .appears(Motion.appears)
                    }
                    if talk?.isOpen == true {
                        Text("You’ll hear a new voice the next time you talk. Playing a sample ends this conversation.")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    // One language is no choice.
                    if languageGroups.count > 1 { languageButton.arrivesAfterLoading(1) }
                    if !genders.isEmpty || !pitches.isEmpty || !availablePlaces.isEmpty {
                        filterChipsRow.arrivesAfterLoading(2)
                    }
                    voiceListContent.arrivesAfterLoading(3)
                } else if !isLoading {
                    PageLoadNotice.failed(Self.noVoices, retry: retryLoading)
                }
            }
            .environment(\.didPageLoad, didLoad)
            .motion(Motion.standard, value: failure)
        }
        .overlay { if isLoading && voices.all.isEmpty { PageLoading() } }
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
            openLanguages()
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
            .contentTransition(.numericText())
            .contentShape(.rect)
            .glassEffect(.control.interactive(), in: .rect(cornerRadius: Metrics.Radius.block))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(name), \(countText)")
        .accessibilityHint("Choose a language")
    }

    private var filterChipsRow: some View {
        ScrollView(.horizontal) {
            GlassEffectContainer(spacing: Metrics.Spacing.zero) {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(genders, id: \.self) { gender in
                        filterChip(gender == .female ? "Women" : "Men", isSelected: filter.gender == gender) {
                            filter.toggleGender(gender)
                        }
                    }
                    ForEach(pitches, id: \.self) { pitch in
                        filterChip("\(pitch.rawValue.capitalized) pitch", isSelected: filter.pitch == pitch) {
                            filter.togglePitch(pitch)
                        }
                    }
                    ForEach(availablePlaces, id: \.self) { place in
                        filterChip(place, isSelected: filter.place == place) {
                            filter.togglePlace(place)
                        }
                    }
                }
            }
        }
        .contentMargins(.horizontal, Metrics.gutter, for: .scrollContent)
        .scrollIndicators(.hidden)
        // The glass swells past the row under his finger.
        .scrollClipDisabled()
        .chipScrollFade()
        .padding(.horizontal, -Metrics.gutter)
        .motion(Motion.standard, value: filter)
    }

    private func filterChip(_ title: String, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.play(.light)
            action()
        } label: {
            Text(title)
                .font(.lineStrong)
                .foregroundStyle(Palette.fg)
                .fixedSize()
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.Search.chip)
                .glassEffect(
                    isSelected
                        ? .regular.tint(accent.opacity(Metrics.Opacity.faded)).interactive() : .control.interactive(),
                    in: .capsule
                )
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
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
            .appears(Motion.fade)
        } else {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(filteredVoices) { voice in
                    VoicePickerRow(
                        voice: voice,
                        isSelected: selectedVoiceID?.lowercased() == voice.id.lowercased(),
                        isPlaying: player.playingID == voice.id,
                        isLoading: player.playingID == voice.id && player.isLoading,
                        accent: accent,
                        onPlayToggle: { togglePlay(voice) },
                        onSelect: { select(voice) }
                    )
                    .transition(Motion.fade)
                }
            }
        }
    }

    private func openLanguages() {
        door.open(
            .voiceLanguages(
                VoiceLanguages(groups: languageGroups, selectedCode: filter.language, accent: accent) { code in
                    filter.setLanguage(code)
                }), zoom: .system)
    }

    private func syncCatalog() {
        guard !voices.all.isEmpty else {
            languageGroups = []
            genders = []
            pitches = []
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
        #if DEBUG
            if demoOpenLanguages, !hasOpenedDemoLanguages {
                hasOpenedDemoLanguages = true
                openLanguages()
            }
        #endif
    }

    private func recomputeFiltered() {
        genders = LiveVoiceCatalog.genders(in: voices.all, forLanguage: filter.language)
        pitches = LiveVoiceCatalog.pitches(in: voices.all, forLanguage: filter.language)
        availablePlaces = LiveVoiceCatalog.places(in: voices.all, forLanguage: filter.language)
        if let activePlace = filter.place, !availablePlaces.contains(activePlace) {
            filter.place = nil
            return
        }
        let found = LiveVoiceCatalog.filter(voices.all, by: filter)
        // The first list arrives by itself; a filter's rows fade and close up.
        if filteredVoices.isEmpty { filteredVoices = found } else { Motion.animate { filteredVoices = found } }
    }

    private func retryLoading() {
        Task { await loadVoices() }
    }

    private func loadVoices() async {
        if !voices.all.isEmpty {
            syncCatalog()
        }
        isLoading = voices.all.isEmpty
        if isLoading { didLoad = true }
        defer { isLoading = false }
        // A read that failed with a list on screen changes nothing on it; with none, the notice says so.
        do { try await voices.refresh() } catch { return }
        syncCatalog()
    }

    private func togglePlay(_ voice: LiveVoiceVoice) {
        if player.playingID == voice.id {
            player.stop()
            return
        }
        failure = nil
        player.play(
            id: voice.id,
            fetch: { try await voices.sample(of: voice.id) },
            onFailure: { failure = "Could not play this voice." }
        )
    }

    private func select(_ voice: LiveVoiceVoice) {
        if let setting, selectedVoiceID?.lowercased() != voice.id.lowercased() {
            failure = nil
            picked = voice.id
            Task {
                let refusal = await actions.changeSetting(setting, to: .string(voice.id), confirmed: false).refusal
                // A newer tap has its own answer.
                guard picked == voice.id else { return }
                picked = nil
                if let refusal { failure = refusal }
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
    /// Its sample is on its way; a tap still stops it.
    let isLoading: Bool
    let accent: Color
    let onPlayToggle: () -> Void
    let onSelect: () -> Void

    var body: some View {
        let subtitle = LiveVoiceCatalog.subtitle(for: voice)
        HStack(spacing: Metrics.Spacing.m) {
            SamplePlayButton(
                name: voice.name, isPlaying: isPlaying, isLoading: isLoading, tint: accent, tap: onPlayToggle
            )
            // The disc, not its larger tap area, lines up with the chips above.
            .padding(.leading, (Metrics.ratingMark - Metrics.tapTarget) / 2)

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
                            .appears(Motion.lands)
                    }
                }
                .motion(Motion.standard, value: isSelected)
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(AID.settingsPluginVoice(voice.id))
        }
    }
}

/// The languages a plugin's voices speak, and the pick (`.voiceLanguages`).
struct VoiceLanguages {
    let groups: [LiveVoiceCatalog.LanguageGroup]
    let selectedCode: String?
    let accent: Color
    let pick: (String?) -> Void
}

/// `PluginVoicePage`'s languages: "Any language" first, then the phone's own, then the rest by name.
struct VoiceLanguageSheet: View {
    let languages: VoiceLanguages
    let close: () -> Void

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ForEach(languages.groups) { group in
                    let isSelected = group.code == languages.selectedCode
                    Button {
                        Haptics.play(.light)
                        languages.pick(group.code)
                        close()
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
                                    .foregroundStyle(languages.accent)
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
        .navigationTitle("Language")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { CloseItem(close: close) }
        .sheetStack()
    }
}
