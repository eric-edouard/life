import CaptureTypes
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAsk {
    static let pendant = SettingsAsk(
        screen: "settings/pendant",
        examples: ["Make the pendant light dimmer", "Only use my computer for transcription"])
}

/// The pendant: how bright its light is, then how Life hears it.
struct PendantPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync

    var body: some View {
        PendantPageContent(isVoiceUnknown: sync.voiceChecks.hasProfile == false)
            .task {
                async let settings: Void = life.refreshSettings()
                async let voice = sync.readVoice()
                _ = await (settings, voice)
            }
    }
}

private struct PendantPageContent: View {
    /// His computer said it doesn't know his voice, so Hey Life can't open.
    var isVoiceUnknown = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: SettingValue?

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: SettingsArea.pendant.title, ask: .pendant) {
            if let view {
                if let setting = view.setting(SettingsMap.light), isVisibleSetting(setting, view: view) {
                    light(setting, isOff: view.phone.isPendantLightOff == true)
                        .padding(.bottom, Metrics.Spacing.l)
                }
                if let setting = view.setting(SettingsMap.transcriber) {
                    SettingsRowButton(
                        title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key)
                    ) { door.openSettings(.speechToText) }
                }
                AreaSettingLine(key: SettingsMap.heyLife)
                if isVoiceUnknown, view.setting(SettingsMap.heyLife)?.value.isOn == true {
                    SettingsRowButton(
                        title: "Voice recognition", detail: "Hey Life works once your voice is confirmed",
                        isFlagged: true
                    ) { door.openSettings(.voiceRecognition) }
                }
                SettingsRowButton(
                    title: "More", detail: "Voice, names, custom words, alerts",
                    id: AID.settingsMore(SettingsArea.pendant.rawValue)
                ) { door.openSettings(.more(.pendant)) }
            } else {
                ReadWait(state: settings[""])
            }
        }
    }

    @ViewBuilder private func light(_ setting: Setting, isOff: Bool) -> some View {
        let value = pending ?? setting.value
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            AreaChoice(setting: setting, pending: $pending)
            if isOff || value.number != nil, !setting.isUnavailable {
                ExampleFigure(
                    caption: "Example",
                    spoken: isOff
                        ? "The pendant with its light off."
                        : "The pendant with its light on \(setting.words(value) ?? "")."
                ) {
                    PendantPicture(light: isOff ? 0 : PendantPicture.light(level: value.number ?? 0), isHanging: true)
                        .frame(height: Metrics.Settings.pendantOnPage)
                        .frame(maxWidth: .infinity)
                }
            }
            if isOff {
                Text("The light is fully off. Developer turns it back on.").font(.line)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

#if DEBUG
    #Preview("Pendant") { PendantPageContent().areaPreview() }
    #Preview("Pendant, dark") { PendantPageContent().areaPreview().preferredColorScheme(.dark) }
    #Preview("Pendant, voice not confirmed") {
        PendantPageContent(isVoiceUnknown: true).areaPreview(["voice.heyLife": "true"])
    }
    #Preview("Pendant, light off") {
        PendantPageContent().areaPreview(["phone.pendantLightOff": "true", "voice.transcriber": #""hybrid""#])
    }
    #Preview("Pendant, none worn") { PendantPageContent().areaPreview(["phone.noPendant": "true"]) }
    #Preview("Pendant, unknown") {
        PendantPageContent().areaPreview(unknown: ["phone.pendantLight", "voice.heyLife", "voice.transcriber"])
    }
    #Preview("Pendant, nothing read") { PendantPageContent().areaPreview(isRead: false) }
    #Preview("Pendant, large text") { PendantPageContent().areaPreview().dynamicTypeSize(.accessibility2) }
#endif
