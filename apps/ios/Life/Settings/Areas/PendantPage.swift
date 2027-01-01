import CaptureTypes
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

/// The pendant: how bright its light is, then how Life hears it. With none paired yet it is where he pairs one.
struct PendantPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @State private var readiness: HeyLifeReadiness?
    @State private var isReading = true

    var body: some View {
        let facts = CaptureFacts(capture)
        let place =
            reported?.place(
                isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant
            ) ?? (capture.hasKnownPendant ? .here : .none)
        let elsewhere = place.reported
        PendantPageContent(
            heyLife: HeyLifeSetup(
                sync: sync, capture: capture, life: life, readiness: readiness,
                isPendantAway: elsewhere != nil ? false : facts.isAway(facts.reading(at: .now)),
                hasPendantElsewhere: elsewhere != nil),
            isReading: isReading, isPaired: capture.hasKnownPendant, isFull: capture.isPendantFull,
            elsewhere: elsewhere, place: place, viewer: reported?.viewer ?? PhoneServices.pendantViewer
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
    var isPaired = true
    /// Its storage is full, heard from it now.
    var isFull = false
    /// Non-nil when another paired phone holds the pendant.
    var elsewhere: ReportedPendant? = nil
    var place: ReportedPendant.Place = .here
    var viewer: ReportedPendant.Viewer = .iphone
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: SettingValue?
    @AppStorage(DeveloperPage.shownKey) private var isDeveloper = false
    /// He asked to pair one here, and hasn't said "Done" yet.
    @State private var isPairing = false

    var body: some View {
        if (isPaired || elsewhere != nil), !isPairing { paired } else { pairing }
    }

    private var pairing: some View {
        PicturePage(title: SettingsArea.pendant.title) {
            PairPendant(hasStarted: $isPairing) { isPairing = false }
        } choices: {
            if !isPairing {
                if onboarding?.pendantState == .undecided {
                    Button("I don’t use one") {
                        onboarding?.setNoPendant(true)
                    }
                    .buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.noPendant")
                }
                LiveVoiceRow()
                if settings.value == nil { ReadWait(state: settings[""]) }
            }
        }
    }

    @ViewBuilder private var speechToText: some View {
        if let setting = settings.value?.setting(SettingsMap.transcriber) {
            SettingsRowButton(
                title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key),
                zooming: { door.openSettings(.speechToText, zoom: .from($0)) }
            )
        }
    }

    private var paired: some View {
        let view = settings.value
        let light = view.flatMap { view in
            view.setting(SettingsMap.light).flatMap { isVisibleSetting($0, view: view, place: place) ? $0 : nil }
        }
        let isOff = view?.phone.isPendantLightOff == true
        // Off is a developer's level: people nearby can no longer see that it records. Once off, it stays shown.
        let off = view.flatMap { view in
            isDeveloper || isOff ? view.setting(SettingsMap.lightOff) : nil
        }
        return PicturePage(title: SettingsArea.pendant.title) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let elsewhere {
                    Text(
                        onboarding?.record.hasNoPendant == true
                            ? elsewhere.stillLinkedLine(for: viewer)
                            : elsewhere.linkedLine(for: viewer)
                    )
                    .font(.line).foregroundStyle(Palette.muted)
                    .accessibilityIdentifier(
                        onboarding?.record.hasNoPendant == true
                            ? "pendant.settings.stillLinked" : "pendant.settings.linkedLine")
                }
                if let light {
                    AreaChoice(setting: light, off: off, pending: $pending)
                } else if view == nil {
                    ReadWait(state: settings[""])
                }
            }
        } picture: {
            if let light { picture(light, isOff: pending.map { $0 == AreaChoice.off } ?? isOff) }
        } choices: {
            if isFull { SettingsAlertCard(alert: .pendantFull, isOwn: true) }
            RemindAgain(ids: ["pendantFull"], about: "When it’s full")
            if view != nil {
                speechToText
                RecordingPrivacyRows(choice: view?.recordingPrivacy)
                SettingsRowButton(
                    title: "Hey Life", detail: heyLife.line(isReading: isReading), isFlagged: heyLife.next.needsHim,
                    id: AID.settingsRow(SettingsMap.heyLife),
                    zooming: { door.openSettings(.ownerVoice, zoom: .from($0)) }
                )
                LiveVoiceRow()
                AreaSettingLine(key: SettingsMap.pressInstruction)
                NamedPlaceRow(area: .pendant)
            }
            if elsewhere != nil, !isPaired, onboarding?.record.hasNoPendant != true,
                ReportedPendant.pairHereTitle(for: viewer) != nil
            {
                Button("I don’t use one") {
                    onboarding?.setNoPendant(true)
                }
                .buttonStyle(.pill(.quiet))
                .accessibilityIdentifier("pendant.settings.noPendant")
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
                Text("No light, even while recording. People nearby can’t tell.").font(.line)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

#if DEBUG
    extension PendantPageContent {
        /// Over a made-up Hey Life, all well unless said.
        init(_ voice: HeyLifeSetup.Voice? = .known, isPaired: Bool = true) {
            self.init(heyLife: .preview(voice), isPaired: isPaired)
        }
    }

    #Preview("Pendant") { PendantPageContent().areaPreview() }
    #Preview("Pendant, dark") { PendantPageContent().areaPreview().preferredColorScheme(.dark) }
    #Preview("Pendant, none paired yet") { PendantPageContent(isPaired: false).areaPreview() }
    #Preview("Pendant, none paired yet, dark") {
        PendantPageContent(isPaired: false).areaPreview().preferredColorScheme(.dark)
    }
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

private struct RecordingPrivacyRows: View {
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
