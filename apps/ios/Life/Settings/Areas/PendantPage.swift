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
    @Environment(CaptureStore.self) private var capture
    @State private var readiness: HeyLifeReadiness?
    @State private var isReading = true

    var body: some View {
        let facts = CaptureFacts(capture)
        PendantPageContent(
            heyLife: HeyLifeSetup(
                sync: sync, capture: capture, life: life, readiness: readiness,
                isPendantAway: facts.isAway(facts.reading(at: .now))),
            isReading: isReading, isFull: capture.isPendantFull
        )
        .task {
            async let settings: Void = life.refreshSettings()
            async let voice = sync.readVoice()
            readiness = await HeyLifeSetup.readReadiness(using: life.api)
            _ = await (settings, voice)
            isReading = false
        }
    }
}

private struct PendantPageContent: View {
    /// Where Hey Life stands; its row leads to the step still missing.
    let heyLife: HeyLifeSetup
    var isReading = false
    /// Its storage is full, heard from it now.
    var isFull = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: SettingValue?

    var body: some View {
        let view = settings.value
        let light = view.flatMap { view in
            view.setting(SettingsMap.light).flatMap { isVisibleSetting($0, view: view) ? $0 : nil }
        }
        PicturePage(title: SettingsArea.pendant.title) {
            if let light {
                AreaChoice(setting: light, pending: $pending)
            } else if view == nil {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let light { picture(light, isOff: view?.phone.isPendantLightOff == true) }
        } choices: {
            if isFull { SettingsAlertCard(alert: .pendantFull, isOwn: true) }
            RemindAgain(ids: ["pendantFull"], about: "When it’s full")
            if let view {
                if let setting = view.setting(SettingsMap.transcriber) {
                    SettingsRowButton(
                        title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key)
                    ) { door.openSettings(.speechToText) }
                }
                SettingsRowButton(
                    title: "Hey Life", detail: heyLife.line(isReading: isReading), isFlagged: heyLife.next.needsHim,
                    id: AID.settingsRow(SettingsMap.heyLife)
                ) { door.openSettings(.ownerVoice) }
                SettingsRowButton(
                    title: "More", detail: "Voice, names, custom words, alerts",
                    id: AID.settingsMore(SettingsArea.pendant.rawValue)
                ) { door.openSettings(.more(.pendant)) }
            }
        }
    }

    @ViewBuilder private func picture(_ setting: Setting, isOff: Bool) -> some View {
        let value = pending ?? setting.value
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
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
    extension PendantPageContent {
        /// Over a made-up Hey Life, all well unless said.
        init(_ voice: HeyLifeSetup.Voice? = .known) {
            self.init(heyLife: .preview(voice))
        }
    }

    #Preview("Pendant") { PendantPageContent().areaPreview() }
    #Preview("Pendant, dark") { PendantPageContent().areaPreview().preferredColorScheme(.dark) }
    #Preview("Pendant, voice not confirmed") {
        PendantPageContent(.unknown).areaPreview(["voice.heyLife": "true"])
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
