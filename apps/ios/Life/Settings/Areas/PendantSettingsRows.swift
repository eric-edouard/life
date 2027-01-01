import CaptureTypes
import Incidents
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

extension SettingsAsk {
    static let pendant = SettingsAsk(
        screen: "settings/pendant",
        examples: ["Make the pendant light dimmer", "Only use my computer for transcription"])
}

/// The Pendant page's settings, the same wherever the pendant is: how it hears him, then the pendant itself. Nothing of
/// them is a second page of its own state. On the Mac, only what the Mac can change, and where the rest is.
struct PendantSettingsRows: View {
    let place: ReportedPendant.Place
    /// What the Hey Life row says; nil until known.
    var heyLife: String?
    var heyLifeNeedsHim = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(SyncStore.self) private var sync
    @Environment(LifeReachability.self) private var reachability

    private var isMac: Bool { PhoneServices.pendantViewer == .mac }

    var body: some View {
        if let view = settings.value, place == .none, !isMac {
            if !view.liveVoice.isEmpty { SettingsBlock { LiveVoiceRow() } }
        } else if let view = settings.value {
            VStack(alignment: .leading, spacing: Metrics.gutter) {
                LastKnownLine()
                SettingsBlock { hearing(view) }
                SettingsBlock { pendant(view) }
                if isMac { SettingsNoteLine(text: "Hey Life, your voice and recording privacy are on your phone.") }
            }
        } else {
            ReadWait(state: settings[""])
        }
    }

    @ViewBuilder private func hearing(_ view: SettingsView) -> some View {
        if !isMac {
            SettingsRowButton(
                title: "Hey Life", detail: heyLife, isFlagged: heyLifeNeedsHim, id: AID.heyLifeRow,
                zooming: { door.openSettings(.ownerVoice, zoom: .from($0)) })
            SettingsRowButton(
                title: SettingsArea.pendant.placeTitle, detail: voice,
                id: AID.settingsMore(SettingsArea.pendant.rawValue),
                zooming: { door.openSettings(.more(.pendant), zoom: .from($0)) })
            RecordingPrivacyRows(choice: view.recordingPrivacy)
        } else if let setting = view.setting(SettingsMap.transcriber) {
            SpeechToTextRow(setting: setting)
        }
        LiveVoiceRow()
    }

    /// What his computer said before says nothing while it can't be reached.
    private var voice: String {
        guard !reachability.isOutOfReach, let knows = sync.voiceChecks.hasProfile else {
            return "Your voice, names, spelling"
        }
        return knows ? "Knows your voice" : "Your voice isn’t confirmed"
    }

    @ViewBuilder private func pendant(_ view: SettingsView) -> some View {
        if let light = view.setting(SettingsMap.light), isVisibleSetting(light, view: view, place: place) {
            SettingsRowButton(
                title: "Light", detail: view.phone.isPendantLightOff == true ? "Off" : light.now,
                id: AID.settingsRow(SettingsMap.light),
                zooming: { door.openSettings(.pendantLight, zoom: .from($0)) })
        }
        let alerts = SettingsMap.pendantAlerts.compactMap(view.setting).filter {
            isVisibleSetting($0, view: view, place: place)
        }
        if !alerts.isEmpty {
            let on = alerts.count { ($0.value.number ?? 0) > 0 }
            SettingsRowButton(
                title: "Alerts",
                detail: alerts.contains(where: \.isUnavailable)
                    ? "Unknown" : on == 0 ? "Off" : "\(on) of \(alerts.count) on",
                id: AID.settingsRow(SettingsMap.pendantAlerts.joined(separator: "+")),
                zooming: {
                    door.open(
                        .settingDetail(SettingDetail(title: "Pendant alerts", keys: alerts.map(\.key))), zoom: .from($0)
                    )
                })
        }
        AreaSettingLine(key: SettingsMap.pressInstruction)
        if place != .none {
            SettingsRowButton(
                title: LightGuide.title, id: "pendant.settings.lightGuide",
                zooming: { door.openSettings(.lightGuide, zoom: .from($0)) })
        }
        if place == .here {
            SettingsRowButton(
                title: "Replace this pendant", id: "pendant.replace",
                zooming: { door.open(.pendantReplace, zoom: .from($0)) })
        }
    }
}

/// Where recordings are transcribed now, and the page that changes it.
struct SpeechToTextRow: View {
    let setting: Setting
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsRowButton(
            title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key),
            zooming: { door.openSettings(.speechToText, zoom: .from($0)) })
    }
}

/// How bright the pendant's light is, on the pendant itself.
struct PendantLightPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(CaptureStore.self) private var capture
    @State private var pending: SettingValue?
    @AppStorage(DeveloperPage.shownKey) private var isDeveloper = false

    var body: some View {
        let view = settings.value
        let light = view?.setting(SettingsMap.light)
        let isOff = view?.phone.isPendantLightOff == true
        // Off is a developer's level: people nearby can no longer see that it records. Once off, it stays shown.
        let off = isDeveloper || isOff ? view?.setting(SettingsMap.lightOff) : nil
        PicturePage(title: "Light") {
            if let light {
                AreaChoice(setting: light, off: off, pending: $pending)
            } else {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let light { picture(light, isOff: pending.map { $0 == AreaChoice.off } ?? isOff) }
        } choices: {
            EmptyView()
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
                    PendantPicture(
                        light: isOff ? 0 : PendantPicture.light(level: value.number ?? 0), isHanging: true,
                        isSquare: capture.shown.deviceKind == .limitless
                    )
                    .frame(height: Metrics.Settings.pendantOnPage).frame(maxWidth: .infinity)
                }
            }
            if isOff {
                Text("No light, even while recording. People nearby can’t tell.").font(.line)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct RecordingPrivacyRows: View {
    let choice: RecordingPrivacy?
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(SyncStore.self) private var sync
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var waiting: [NewVoice]?
    @State private var failed = false

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            SettingsRowButton(
                title: "Recording privacy", detail: choice?.summary ?? "Unknown",
                zooming: { door.openSettings(.recordingPrivacy, zoom: .from($0)) })
            if choice?.myConversations == true {
                SettingsRowButton(
                    title: "New voices",
                    detail: waiting.map { $0.isEmpty ? "None waiting" : "\($0.count) waiting" }
                        ?? (failed ? "Unknown" : nil),
                    zooming: { door.openSettings(.newVoices, zoom: .from($0)) })
                if waiting?.contains(where: { $0.needsAttention(at: .now) }) == true {
                    Button {
                        door.openSettings(.newVoices, zoom: .system)
                    } label: {
                        HStack(spacing: Metrics.Spacing.m) {
                            SettingsAlertMark(size: Metrics.Settings.alertMark)
                            Text("Life couldn’t check some voices for a day.").font(.rowTitle).foregroundStyle(
                                Palette.fg)
                        }.settingsCard("Needs you", id: AID.settingsAlert)
                    }.buttonStyle(.plain)
                }
            }
        }
        .task(id: isTopLayer && choice?.myConversations == true) {
            guard choice?.myConversations == true else { waiting = nil; return }
            guard isTopLayer else { return }
            let rows = try? await sync.client?.newVoices(for: choice)
            guard !Task.isCancelled else { return }
            waiting = rows
            failed = rows == nil
        }
    }
}

#if DEBUG
    #Preview("Light") { PendantLightPage().areaPreview() }
    #Preview("Light, off, dark") {
        PendantLightPage().areaPreview(["phone.pendantLightOff": "true"]).preferredColorScheme(.dark)
    }
    #Preview("Light, unknown") { PendantLightPage().areaPreview(unknown: ["phone.pendantLight"]) }
#endif
