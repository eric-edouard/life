import CaptureTypes
import Incidents
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// The pendant's named place: how Life knows voices and words, its light, its alerts, and what stands in for it.
struct PendantMorePage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(SyncStore.self) private var sync

    var body: some View {
        // What his computer said before says nothing while it can't be reached.
        PendantMoreContent(knowsVoice: reachability.isOutOfReach ? nil : sync.voiceChecks.hasProfile)
            .task(id: reachability.isOutOfReach) {
                async let settings: Void = settingsActions.refreshSettings()
                async let voice = sync.readVoice()
                _ = await (settings, voice)
            }
    }
}

private struct PendantMoreContent: View {
    /// Nil: his computer hasn't said.
    let knowsVoice: Bool?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @Environment(OutsideThreadDoor.self) private var door

    private static let androidSync = "phone.androidSyncOn"
    private static let noPendant = "phone.noPendant"
    private static let drawn = Set(
        SettingsMap.speakerNames + SettingsMap.pendantAlerts + [SettingsMap.customWords, androidSync, noPendant])

    private var isPaired: Bool { capture.hasKnownPendant }
    private var pendantPlace: ReportedPendant.Place {
        reported?.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant)
            ?? (capture.hasKnownPendant ? .here : .none)
    }

    var body: some View {
        NamedPlacePage(area: .pendant) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                LastKnownLine()
                PlaceTileGrid { tiles }
            }
        } rows: {
            if isPaired {
                SettingsRowButton(
                    title: "Replace this pendant", detail: "Pair a different pendant", id: "pendant.replace",
                    zooming: { door.open(.pendantReplace, zoom: .from($0)) })
            }
            NamedPlaceFoot(area: .pendant, drawn: Self.drawn)
            if settings.value == nil { ReadWait(state: settings[""]) }
        }
    }

    @ViewBuilder private var tiles: some View {
        PlaceTile(
            title: "Voice recognition",
            words: knowsVoice.map { $0 ? "Knows your voice" : "Not confirmed" } ?? VoiceRecognitionWords.cantCheck,
            zooming: { door.openSettings(.voiceRecognition, zoom: .from($0)) }
        ) { PendantPlacePicture(what: .voice(isKnown: knowsVoice == true)) }
        if let view = settings.value {
            speakerNames(SettingsMap.speakerNames.compactMap(view.setting))
            if let words = view.setting(SettingsMap.customWords) { customWords(words) }
        }
        if isPaired {
            PlaceTile(
                title: LightGuide.title, words: "What each color says",
                zooming: { door.openSettings(.lightGuide, zoom: .from($0)) }
            ) { PendantPlacePicture(what: .light) }
            .accessibilityIdentifier("pendant.settings.lightGuide")
            if let view = settings.value {
                alerts(
                    SettingsMap.pendantAlerts.compactMap(view.setting).filter {
                        isVisibleSetting($0, view: view, place: pendantPlace)
                    })
            }
            PlaceSettingTile(key: Self.androidSync, words: "Android phones only") { value in
                PendantPlacePicture(what: .androidSync(isOn: value.isOn))
            }
        }
    }

    @ViewBuilder private func speakerNames(_ held: [Setting]) -> some View {
        if !held.isEmpty {
            let names = SpeakerNames(held)
            PlaceTile(
                title: "Speaker names", words: names?.words ?? "Unknown",
                zooming: { door.open(.pendantSheet(.speakerNames), zoom: .from($0)) }
            ) {
                PendantPlacePicture(
                    what: .speakers(isNamed: held.first?.value.isOn == true, isGuessed: names == .suggestions))
            }
            .accessibilityIdentifier(AID.settingsRow(SettingsMap.speakerNames.joined(separator: "+")))
        }
    }

    private func customWords(_ setting: Setting) -> some View {
        let words = setting.isUnavailable ? [] : setting.value.items
        let count = words.count
        return PlaceTile(
            title: setting.label,
            words: setting.isUnavailable
                ? "Unknown" : count == 0 ? "None yet" : count == 1 ? "1 word" : "\(count) words",
            zooming: { door.openSetting(setting, zoom: .from($0)) }
        ) { SpelledWord(word: words.last.flatMap { Setting.words($0) }) }
        .accessibilityIdentifier(AID.settingsRow(setting.key))
    }

    @ViewBuilder private func alerts(_ held: [Setting]) -> some View {
        if !held.isEmpty {
            let isUnknown = held.contains(where: \.isUnavailable)
            let on = held.count { ($0.value.number ?? 0) > 0 }
            let battery = held.first { $0.key == SettingsMap.pendantAlerts[0] }?.value.number ?? 0
            PlaceTile(
                title: "Pendant alerts",
                words: isUnknown ? "Unknown" : on == 0 ? "Off" : "\(on) of \(held.count) on",
                zooming: {
                    door.open(
                        .settingDetail(SettingDetail(title: "Pendant alerts", keys: held.map(\.key))), zoom: .from($0))
                }
            ) {
                PendantPlacePicture(what: .battery(threshold: Double(battery))).overlay {
                    Glyph(.bell, size: 24).foregroundStyle(Palette.fg).offset(x: 18, y: 1)
                }
            }
            .accessibilityIdentifier(AID.settingsRow(SettingsMap.pendantAlerts.joined(separator: "+")))
        }
    }
}

/// His newest word over the line that says it is spelled right.
private struct SpelledWord: View {
    let word: String?

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Text(word ?? "Abc").font(.settingsFigure).foregroundStyle(Palette.fg)
            Capsule().fill(Palette.ok).frame(width: Metrics.Settings.spelledRule, height: Metrics.Spacing.xs)
        }
        .dynamicTypeSize(.large)
    }
}

/// The small drawings of Voice and alerts, on one 140 by 80 box.
private struct PendantPlacePicture: View {
    enum What: Equatable {
        case voice(isKnown: Bool)
        case speakers(isNamed: Bool, isGuessed: Bool)
        case light
        /// The battery at the level that warns him.
        case battery(threshold: Double)
        case androidSync(isOn: Bool)
        case phone
    }

    private static let rays: [CGFloat] = [9, 16, 6, 18, 11, 14, 7]

    let what: What

    var body: some View {
        PlacePicture { context in
            switch what {
            case .voice(let isKnown): Self.voice(isKnown ? Palette.fg : Palette.frame, in: context)
            case .speakers(let isNamed, let isGuessed):
                let guess = isGuessed ? Palette.ai.opacity(0.5) : Palette.frame
                context.block(
                    CGRect(x: 6, y: 10, width: 40, height: 10), radius: 5, isNamed ? Palette.ai : Palette.frame)
                context.block(CGRect(x: 6, y: 25, width: 110, height: 9), radius: 4.5, Palette.frame)
                context.block(CGRect(x: 6, y: 46, width: 28, height: 10), radius: 5, guess)
                context.block(CGRect(x: 6, y: 61, width: 84, height: 9), radius: 4.5, Palette.frame)
            case .light:
                let blue = PendantLight.Colour.blue.led
                Self.disc(34, blue.opacity(0.18), in: context)
                Self.disc(25, Palette.frame, in: context)
                Self.disc(21, Palette.line, in: context)
                Self.disc(6, blue, in: context)
            case .battery(let threshold):
                context.block(CGRect(x: 20, y: 24, width: 86, height: 34), radius: 9, Palette.frame)
                context.block(CGRect(x: 108, y: 34, width: 5, height: 14), radius: 2.5, Palette.frame)
                let width: CGFloat = max(6, 76 * CGFloat(min(threshold, 100)) / 100)
                context.block(CGRect(x: 25, y: 29, width: width, height: 24), radius: 5, Palette.flag)
            case .androidSync(let isOn):
                let ink = isOn ? Palette.fg : Palette.faint
                Self.disc(18, Palette.frame, atX: 26, in: context)
                Self.disc(5, Palette.fg, atX: 26, in: context)
                context.block(CGRect(x: 98, y: 10, width: 34, height: 60), radius: 9, Palette.frame)
                context.block(CGRect(x: 101, y: 13, width: 28, height: 54), radius: 7, Palette.line)
                context.line([CGPoint(x: 52, y: 40), CGPoint(x: 86, y: 40)], width: 4, ink)
                context.line(
                    [CGPoint(x: 78, y: 32), CGPoint(x: 87, y: 40), CGPoint(x: 78, y: 48)], width: 4, ink)
            case .phone:
                context.block(CGRect(x: 51, y: 6, width: 38, height: 68), radius: 10, Palette.frame)
                context.block(CGRect(x: 54, y: 9, width: 32, height: 62), radius: 8, Palette.line)
            }
        }
    }

    private static func voice(_ color: Color, in context: GraphicsContext) {
        for ray in 0..<26 {
            var turned = context
            turned.translateBy(x: 70, y: 40)
            turned.rotate(by: .degrees(Double(ray) / 26 * 360))
            let end: CGFloat = 20 + rays[ray % rays.count]
            turned.line([CGPoint(x: 0, y: -18), CGPoint(x: 0, y: -end)], width: 3, color)
        }
    }

    private static func disc(_ radius: CGFloat, _ color: Color, atX x: CGFloat = 70, in context: GraphicsContext) {
        context.block(
            CGRect(x: x - radius, y: 40 - radius, width: radius * 2, height: radius * 2), radius: radius, color)
    }
}

#if DEBUG
    #Preview("Voice and alerts") { PendantMoreContent(knowsVoice: true).areaPreview() }
    #Preview("Voice and alerts, long") {
        PendantMoreContent(knowsVoice: false).areaPreview([
            "vocabulary": #"["Oakridge","Nok","Bellweather"]"#, "voiceNaming": "true", "voiceGuessesShown": "true",
        ])
    }
    #Preview("Voice and alerts, all off") {
        PendantMoreContent(knowsVoice: false).areaPreview([
            "voice.speakers": "false", "phone.pendantBatteryWarning": "0", "phone.pendantStorageWarning": "0",
            "openAppAfterMinutes": "0", "phone.noPendant": "true",
        ])
    }
    #Preview("Voice and alerts, dark") {
        PendantMoreContent(knowsVoice: true).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Voice and alerts, nothing read") { PendantMoreContent(knowsVoice: nil).areaPreview(isRead: false) }
    #Preview("Voice and alerts, largest text") {
        PendantMoreContent(knowsVoice: true).areaPreview().dynamicTypeSize(.accessibility5)
    }
    #Preview("Voice and alerts, unknown") {
        PendantMoreContent(knowsVoice: nil).areaPreview(
            unknown: ["vocabulary", "voice.speakers", "openAppAfterMinutes"])
    }
#endif
