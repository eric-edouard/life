import LifeSettingsMeta
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What everything that notifies him sounds like: each kind, each messaging app, then the people and chats with their
/// own sound.
struct NotificationSoundsPage: View {
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(MessagingStore.self) private var messaging
    @Environment(PartyBook.self) private var parties
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @State private var player = SamplePlayer()
    @State private var failure: String?

    var body: some View {
        let view = settings.value
        let own = view?.ownSounds
        let networks = MessagingNetwork.sorted(
            MessagingNetwork.all(
                reaches: messaging.list.read.value?.networkReach ?? [], integrations: integrations.value))
        let pictures = (own?.people ?? []).compactMap(\.picture?.id) + (own?.chats ?? []).compactMap(\.picture?.id)
        SettingsPageScaffold(title: "Sounds", ask: .interruptions) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                LastKnownLine()
                if view?.setting(SettingsMap.notificationSounds) == nil {
                    ReadWait(state: settings[""])
                } else {
                    SettingsFailure(text: failure)
                    ForEach(SoundPlace.kinds(hasPendant: onboarding?.pendantState != .absent), id: \.self) { kind in
                        row(kind) { EmptyView() }
                    }
                    if own != nil, !networks.isEmpty {
                        SettingsGroupTitle(title: "Messaging apps")
                        ForEach(networks) { network in
                            row(
                                .source(network.source, name: network.label),
                                isOff: !MessageNotificationsState.isOn(for: network.source, in: view)
                            ) {
                                ProductTile(
                                    product: KnownProduct(id: network.source), name: network.label,
                                    appearance: network.integration?.appearance)
                            }
                        }
                    }
                    if let own, !own.people.isEmpty || !own.chats.isEmpty {
                        SettingsGroupTitle(title: "Their own sound")
                        ForEach(own.people) { person in
                            row(.person(ref: person.ref, name: person.name)) {
                                Face(name: person.name, kind: person.partyKind, pictureID: person.picture?.id)
                            }
                        }
                        ForEach(own.chats) { chat in
                            row(.chat(ref: chat.ref, name: chat.name)) {
                                Face(
                                    name: chat.name, kind: chat.partyKind, pictureID: chat.picture?.id,
                                    isGroup: chat.isGroup)
                            }
                        }
                    }
                    NewSoundRow().padding(.top, Metrics.Spacing.s)
                }
            }
        }
        .task { await actions.refreshNetworks() }
        .task(id: pictures) { if !pictures.isEmpty { await parties.pictures.want(pictures) } }
        .onDisappear { player.stop() }
    }

    private func row(
        _ place: SoundPlace, isOff: Bool = false, @ViewBuilder mark: () -> some View
    ) -> some View {
        let chosen = place.chosen(in: settings.value)
        let words = place.words(for: chosen, in: settings.value)
        return SoundPlaceRow(
            place: place, detail: isOff ? "\(words). Message notifications are off" : words, sound: chosen,
            player: player, failure: $failure, mark: mark)
    }
}

/// One place and what it plays: a tap opens its sounds, and a sound of its own can be heard.
private struct SoundPlaceRow<Mark: View>: View {
    let place: SoundPlace
    let detail: String
    let sound: String?
    let player: SamplePlayer
    @Binding var failure: String?
    @ViewBuilder let mark: Mark
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, place.name)
        HStack(spacing: Metrics.Spacing.s) {
            Button {
                door.openSettings(.notificationSound(place), zoom: .from(source))
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    mark
                    SettingsRowWords(title: place.name, detail: detail, isFlagged: false)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .pageZoomSource(source)
            if let sound, sound != SoundPlace.systemDefault {
                SoundPlayButton(id: sound, key: "\(place)", name: place.name, player: player, failure: $failure)
            }
        }
    }
}

/// Hears a notification sound by its id. `key` tells apart two rows with the same sound.
private struct SoundPlayButton: View {
    let id: String
    let key: String
    let name: String
    let player: SamplePlayer
    @Binding var failure: String?
    @Environment(LifeSettingsActions.self) private var actions

    var body: some View {
        let isPlaying = player.playingID == key
        SamplePlayButton(name: name, isPlaying: isPlaying, isLoading: isPlaying && player.isLoading) {
            if isPlaying { player.stop() } else { player.hear(id, key: key, from: actions) { failure = $0 } }
        }
    }
}

extension SamplePlayer {
    /// Plays notification sound `sound`, as the row `key`; `failed` gets why it couldn't, nil as it starts.
    fileprivate func hear(
        _ sound: String, key: String, from actions: LifeSettingsActions, failed: @escaping @MainActor (String?) -> Void
    ) {
        failed(nil)
        play(id: key, fetch: { await actions.soundAudio(sound) }, onFailure: { failed("Couldn’t play this sound.") })
    }
}

/// The way to a sound that isn't there yet: he says it, and Life finds or makes it.
private struct NewSoundRow: View {
    var place: SoundPlace?
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeReachability.self) private var reachability

    var body: some View {
        SettingsRowButton(title: "New sound", detail: "Say what it should sound like", mark: .sparkle) {
            door.open(.settings(.ask(.sound(for: place))), zoom: .system)
        }
        .disabled(reachability.isOutOfReach)
    }
}

/// The sounds one place can have: a tap picks one and plays it.
struct NotificationSoundPage: View {
    let place: SoundPlace
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings
    @State private var player = SamplePlayer()
    /// The one he just tapped, ticked at once, and until Life's own read says something new.
    @State private var picked: SoundPlace.Option?
    /// Moves on at every pick: only the newest one's end counts.
    @State private var picks = 0
    @State private var isSaving = false
    @State private var failure: String?

    var body: some View {
        let view = settings.value
        let held = place.chosen(in: view)
        let current: String? = picked.map(\.sound) ?? held
        SettingsPageScaffold(title: place.name, question: "What should it sound like?", ask: .interruptions) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                LastKnownLine()
                if view?.setting(SettingsMap.notificationSounds) == nil {
                    ReadWait(state: settings[""])
                } else {
                    SettingsFailure(text: failure)
                    ForEach(place.options(in: view)) { option in
                        row(option, isChosen: option.sound == current)
                    }
                    NewSoundRow(place: place).padding(.top, Metrics.Spacing.s)
                }
            }
        }
        .task { await actions.refreshSettings() }
        .onChange(of: held) { if !isSaving { picked = nil } }
        .onDisappear { player.stop() }
    }

    private func row(_ option: SoundPlace.Option, isChosen: Bool) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Button {
                Haptics.play(.light)
                pick(option, isChosen: isChosen)
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    SettingsRowWords(title: option.name, detail: option.detail, isFlagged: false)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if isChosen {
                        Glyph(.tick, size: 18).foregroundStyle(Palette.ok).appears(Motion.lands)
                    }
                }
                .padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(reachability.isOutOfReach)
            .accessibilityAddTraits(isChosen ? .isSelected : [])
            if let sound = option.sound, option.isPlayable {
                SoundPlayButton(id: sound, key: sound, name: option.name, player: player, failure: $failure)
            }
        }
        .motion(Motion.standard, value: isChosen)
    }

    private func pick(_ option: SoundPlace.Option, isChosen: Bool) {
        if let sound = option.sound, option.isPlayable {
            player.hear(sound, key: sound, from: actions) { failure = $0 }
        } else {
            player.stop()
        }
        guard !isChosen else { return }
        picks += 1
        let mine = picks
        (picked, failure, isSaving) = (option, nil, true)
        Task {
            let refusal = await actions.changeSound(option.sound, of: place).refusal
            guard picks == mine else { return }
            isSaving = false
            if let refusal { (picked, failure) = (nil, refusal) }
        }
    }
}
