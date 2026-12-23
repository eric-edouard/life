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

    var body: some View {
        PendantPageContent().task { await life.refreshSettings() }
    }
}

private struct PendantPageContent: View {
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
                    PendantPicture(light: isOff ? 0 : Self.glow(value.number ?? 0), isHanging: true)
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

    /// The picture's glow for a light level of 0 to 100: the dimmest still shows.
    private static func glow(_ level: Int) -> Double { 0.22 + 0.78 * Double(min(max(level, 0), 100)) / 100 }
}

#if DEBUG
    #Preview("Pendant") { PendantPageContent().areaPreview() }
    #Preview("Pendant, dark") { PendantPageContent().areaPreview().preferredColorScheme(.dark) }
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
