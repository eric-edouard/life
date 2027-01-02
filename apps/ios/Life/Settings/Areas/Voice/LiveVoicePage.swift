import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Settings, Live voice: who he talks with, how it sounds, and the keys on his computer. The gear of the voice bar opens it.
struct LiveVoicePage: View {
    private static let off = "Off"

    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(LiveVoiceVoices.self) private var voices
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    /// Who he just picked, shown at once while Life saves it.
    @State private var picked: String?
    @State private var failure: String?

    private var providers: [LiveVoiceProvider] { settings.value?.liveVoice ?? [] }
    private var provider: LiveVoiceProvider? { providers.first(where: \.isOn) }
    private var choice: Setting? { settings.value?.setting(SettingsMap.liveVoiceProvider) }

    var body: some View {
        PicturePage(title: "Live voice") {
            let accent = ProductTile.accentColor(provider?.accent) ?? Palette.muted
            ZStack {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius, style: .continuous)
                    .fill(accent.opacity(Metrics.Opacity.well))
                LiveVoiceHeroWave(accent: accent, isAnimating: false)
            }
            .frame(maxWidth: .infinity)
            .frame(height: LiveVoiceHeroWave.heroHeight)
            .accessibilityHidden(true)
        } choices: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                SettingsFailure(text: failure)
                if providers.isEmpty {
                    ReadWait(state: settings[""]) { door.openUpdates() }
                } else if !providers.contains(where: \.hasKey) {
                    firstKey
                } else {
                    who
                    if let provider { sound(of: provider) }
                    keys
                }
            }
            .disabled(reachability.isOutOfReach)
            .motion(Motion.standard, value: provider)
        }
        .task { await actions.refreshSettings() }
        // The names of the voices are the provider's own.
        .task(id: provider?.id) {
            await actions.refreshLiveVoice()
            voices.clear()
            guard provider != nil else { return }
            do { try await voices.refresh() } catch { /* The row keeps no name until they load. */  }
        }
    }

    /// Nothing to talk with yet: the two there are, each a tap from its key.
    @ViewBuilder private var firstKey: some View {
        Text("Talk out loud with Life, back and forth, using your own account.")
            .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(providers) { provider in
                SettingsRowButton(
                    title: provider.name, detail: "Add your \(provider.company) key",
                    id: AID.liveVoiceKey(provider.id),
                    zooming: { door.open(.pendant(.detail(.liveVoiceKey(provider))), zoom: .from($0)) })
            }
        }
    }

    @ViewBuilder private var who: some View {
        if let choice {
            let choices = choice.choices ?? []
            let on = choices.first { $0.value.text == provider?.id }?.label ?? Self.off
            ChoicePills(
                choices: choices.map(\.label),
                selection: Binding(
                    get: { picked ?? on },
                    set: { label in
                        if let next = choices.first(where: { $0.label == label }) { pick(next, in: choice) }
                    })
            )
            .accessibilityIdentifier(AID.settingsRow(choice.key))
        }
    }

    @ViewBuilder private func sound(of provider: LiveVoiceProvider) -> some View {
        let view = settings.value
        VStack(spacing: Metrics.Spacing.zero) {
            if let voice = view?.setting(provider.settingKey("voice")) {
                SettingsRowButton(
                    title: "Voice", detail: voices.name(for: voice.value.text), id: AID.settingsRow(voice.key),
                    zooming: { door.openSettings(.liveVoiceVoices, zoom: .from($0)) })
            }
            if let language = view?.setting(provider.settingKey("language")) {
                SettingsRowButton(
                    title: "Language", detail: language.now, id: AID.settingsRow(language.key),
                    zooming: {
                        door.open(
                            .settings(.detail(SettingDetail(title: "Language", keys: [language.key]))), zoom: .from($0))
                    })
            }
        }
        if let speed = view?.setting(provider.settingKey("speed")) {
            SettingField(setting: speed, label: "Speed", change: { save(speed, to: $0) })
        }
        if let ticks = view?.setting(provider.settingKey("softTicks")) {
            SettingField(setting: ticks, label: "Soft ticks", change: { save(ticks, to: $0) })
        }
    }

    private var keys: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(providers.filter(\.hasKey)) { provider in
                SettingsRowButton(
                    title: "\(provider.company) key", detail: "On your computer", id: AID.liveVoiceKey(provider.id),
                    zooming: { door.open(.pendant(.detail(.liveVoiceKey(provider))), zoom: .from($0)) })
            }
        }
    }

    /// Picking one without a key asks for it; adding it picks it.
    private func pick(_ next: Setting.Choice, in setting: Setting) {
        if let wanted = providers.first(where: { $0.id == next.value.text }), !wanted.hasKey {
            door.open(.pendant(.detail(.liveVoiceKey(wanted))), zoom: .system)
            return
        }
        picked = next.label
        failure = nil
        Task {
            let refusal = await actions.changeSetting(setting, to: next.value, confirmed: false).refusal
            // A newer pick has its own answer.
            guard picked == next.label else { return }
            (picked, failure) = (nil, refusal)
        }
    }

    private func save(_ setting: Setting, to value: SettingValue) {
        failure = nil
        Task { failure = await actions.changeSetting(setting, to: value, confirmed: false).refusal }
    }
}

/// The page's row on Pendant's: he can talk with or without a pendant.
struct LiveVoiceRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let providers = settings.value?.liveVoice ?? []
        if !providers.isEmpty {
            SettingsRowButton(
                title: "Live voice",
                detail: providers.first(where: \.isOn)?.name
                    ?? (providers.contains(where: \.hasKey) ? "Off" : "Not set up"),
                id: AID.settingsRow(SettingsMap.liveVoiceProvider),
                zooming: { door.openSettings(.liveVoice, zoom: .from($0)) })
        }
    }
}

/// One provider's key: added, replaced or removed on his computer. It leaves this view the moment it is sent, or the view
/// closes; nothing of it is kept on the phone.
struct LiveVoiceKeySheet: View {
    let provider: LiveVoiceProvider
    let close: () -> Void
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    @State private var key = ""
    @State private var isBusy = false
    @State private var isReplacing = false
    @State private var failure: String?
    @FocusState private var isTyping: Bool

    private var isAdding: Bool { !provider.hasKey || isReplacing }

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            VStack(spacing: Metrics.Spacing.s) {
                Text(isAdding ? "Add your \(provider.company) key" : "Your \(provider.company) key")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                Balanced { Text(lead).font(.titleLight).foregroundStyle(Palette.muted) }
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            if isAdding { adding } else { kept }
        }
        .disabled(reachability.isOutOfReach)
        .motion(Motion.standard, value: isAdding)
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .onDisappear { key = "" }
    }

    private var lead: String {
        isAdding
            ? "\(provider.name) runs on your own \(provider.company) account, which bills you. "
                + "While you talk, \(provider.company) hears you and gets recent messages from your Life chat."
            : "It’s kept on your computer and used only while you talk."
    }

    @ViewBuilder private var adding: some View {
        VStack(spacing: Metrics.Spacing.compact) {
            Text("\(provider.company) key").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            SecureField("\(provider.company) key", text: $key, prompt: Text(verbatim: ""))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .font(.body15).foregroundStyle(Palette.fg).tint(Palette.fg)
                .focused($isTyping).onSubmit(save)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.askDisc)
                // The field's padding takes the tap too.
                .background {
                    RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous).fill(Palette.tint)
                        .onTapGesture { isTyping = true }.accessibilityHidden(true)
                }
                .accessibilityIdentifier(AID.liveVoiceKeyField)
        }
        SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
        Button("Save", action: save).buttonStyle(.pill(.filled, isBusy: isBusy)).disabled(isBusy)
            .accessibilityIdentifier(AID.liveVoiceKeySave)
        Link(destination: provider.keyPage) {
            Text("Get a key from \(provider.company)").font(.line).underline().foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).contentShape(.rect)
        }
    }

    @ViewBuilder private var kept: some View {
        SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
        Button("Replace") { isReplacing = true }.buttonStyle(.pill(.quiet)).disabled(isBusy)
        Button("Remove", action: confirmRemove).buttonStyle(.pill(.quiet, isBusy: isBusy)).disabled(isBusy)
    }

    private func save() {
        let sent = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isBusy else { return }
        guard !sent.isEmpty else {
            failure = "Paste the key first."
            return
        }
        key = ""
        change(to: sent)
    }

    private func confirmRemove() {
        door.open(
            .confirm(
                .init(
                    title: "Remove your \(provider.company) key?",
                    message: "You can’t talk with \(provider.name) until you add one again.", action: "Remove",
                    isDestructive: true
                ) { change(to: nil) }), zoom: .system)
    }

    private func change(to next: String?) {
        (isBusy, failure) = (true, nil)
        Task<Void, Never> {
            defer { isBusy = false }
            do {
                try await actions.changeLiveVoiceKey(next, of: provider.id)
                Haptics.play(.success)
                close()
            } catch {
                let reason = MCPError.of(error)
                if reason != .cancelled { failure = reason.reason }
            }
        }
    }
}
