import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Where his recordings become text, of the places this app can draw. A place Life adds later still shows as a choice.
enum SpeechPlace: Hashable {
    case computer, someCloud, cloud

    init?(_ value: SettingValue) {
        switch value {
        case .null, .string("local"): self = .computer
        case .string("hybrid"): self = .someCloud
        case .string("mai"): self = .cloud
        default: return nil
        }
    }

    /// The choice Life holds: not set is on his computer.
    static func choice(in setting: Setting) -> Setting.Choice? {
        let place = SpeechPlace(setting.value)
        return setting.choices?.first { $0.value == setting.value || place != nil && SpeechPlace($0.value) == place }
    }

    /// What it is now, in a row's second line.
    static func now(_ setting: Setting) -> String {
        setting.isUnavailable ? "Unknown" : choice(in: setting)?.label ?? setting.now
    }
}

/// Speech to text: where recordings are transcribed, seen before it is chosen, then the other places his voice becomes
/// text.
struct SpeechToTextPage: View {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(SyncStore.self) private var sync

    var body: some View {
        SpeechToTextContent().task {
            async let settings: Void = settingsActions.refreshSettings()
            async let voice = sync.readVoice()
            _ = await (settings, voice)
        }
    }
}

private struct SpeechToTextContent: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(CaptureStore.self) private var capture: CaptureStore?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(SyncStore.self) private var sync: SyncStore?
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage("callsVoicePromptDismissed") private var voicePromptDismissed = false
    /// What he slid to and hasn't chosen: nothing is sent anywhere until he taps the button under it.
    @State private var picked: SettingValue?
    @State private var failure: String?
    @State private var isSaving = false

    init(picked: SettingValue? = nil) { _picked = State(initialValue: picked) }

    private var pendantState: PendantState {
        onboarding?.pendantState
            ?? PendantState(
                hasKnownPendant: capture?.hasKnownPendant ?? true,
                hasNoPendant: settings.value?.phone.hasNoPendant == true)
    }

    private var listensToCalls: Bool { settings.value?.setting("voice.listensToCalls")?.value.isOn == true }
    private var showsVoiceIdentity: Bool { pendantState == .paired || listensToCalls }
    private var showsTeachVoicePrompt: Bool {
        pendantState == .absent && listensToCalls && !voicePromptDismissed && sync?.voiceChecks.hasProfile == false
    }

    var body: some View {
        let view = settings.value
        let setting = view?.setting(SettingsMap.transcriber)
        let place = setting.flatMap { picked ?? Self.now($0) }.flatMap(SpeechPlace.init)
        let setup = view?.macStep("transcription")
        PicturePage(title: "Speech to text", subtitle: "Where are recordings transcribed?") {
            if let setting {
                choice(setting)
            } else if view == nil {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let place {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    ExampleFigure(caption: "Example", spoken: SpeechPicture.spoken(place)) {
                        SpeechPicture(place: place)
                    }
                    SettingsNoteLine(text: note(place, setup: setup))
                }
            }
        } choices: {
            if let view {
                if let place, place != .computer, let setup, setup.status.needsHim, let words = view.macStepWords {
                    MacStepRows(steps: [setup], words: words).padding(.bottom, Metrics.Spacing.l)
                }
                if showsTeachVoicePrompt {
                    TeachVoiceInlineRow(
                        teach: {
                            voicePromptDismissed = true
                            door.open(.pendantSheet(.recordVoice(known: nil, saved: { _ in })), zoom: .system)
                        },
                        dismiss: { voicePromptDismissed = true }
                    )
                    .padding(.bottom, Metrics.Spacing.m)
                }
                ForEach(SettingsMap.speechToText, id: \.self) { key in
                    if key != "voice.heyLifeTranscriber" || pendantState == .paired {
                        AreaSettingLine(key: key)
                    }
                }
                if let words = view.setting(SettingsMap.customWords) {
                    let count = words.isUnavailable ? 0 : words.value.items.count
                    SettingsRowButton(
                        title: words.label,
                        detail: words.isUnavailable
                            ? "Unknown" : count == 0 ? "None yet" : count == 1 ? "1 word" : "\(count) words",
                        id: AID.settingsRow(words.key),
                        zooming: { door.openSetting(words, zoom: .from($0)) }
                    )
                }
                if showsVoiceIdentity {
                    let speakerSettings = SettingsMap.speakerNames.compactMap(view.setting)
                    if !speakerSettings.isEmpty {
                        let names = SpeakerNames(speakerSettings)
                        SettingsRowButton(
                            title: "Speaker names", detail: names?.words ?? "Unknown",
                            id: AID.settingsRow(SettingsMap.speakerNames.joined(separator: "+")),
                            zooming: { door.open(.pendantSheet(.speakerNames), zoom: .from($0)) }
                        )
                    }
                    let knowsVoice = reachability.isOutOfReach ? nil : sync?.voiceChecks.hasProfile
                    SettingsRowButton(
                        title: "Voice recognition",
                        detail: knowsVoice.map { $0 ? "Knows your voice" : "Not confirmed" }
                            ?? VoiceRecognitionWords.cantCheck,
                        zooming: { door.openSettings(.voiceRecognition, zoom: .from($0)) }
                    )
                }
            }
        }
    }

    /// The choice Life holds; nil when it couldn't be read.
    private static func now(_ setting: Setting) -> SettingValue? {
        setting.isUnavailable ? nil : SpeechPlace.choice(in: setting)?.value
    }

    private func choice(_ setting: Setting) -> some View {
        let now = Self.now(setting)
        let shown = picked ?? now
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ChoiceSelector(
                label: "Speech to text", choices: (setting.choices ?? []).map { ($0.value, $0.label) },
                selection: shown
            ) { value in
                (picked, failure) = (value == now ? nil : value, nil)
            }
            .disabled(reachability.isOutOfReach || setting.isUnavailable || isSaving)
            if setting.isUnavailable { Text("Unknown").font(.line).foregroundStyle(Palette.muted) }
            if let picked, picked != now {
                Button(Self.action(from: now.flatMap(SpeechPlace.init), to: SpeechPlace(picked))) {
                    save(picked, to: setting)
                }
                .buttonStyle(.pill(.filled, isBusy: isSaving)).disabled(reachability.isOutOfReach || isSaving)
                .accessibilityIdentifier(AID.wordsSave)
                .appears()
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        .onChange(of: setting.value) { picked = nil }
    }

    /// Less leaving his computer is a plain change; more names who hears him.
    private static func action(from now: SpeechPlace?, to place: SpeechPlace?) -> String {
        switch (now, place) {
        case (_, .computer), (.cloud, .someCloud), (_, nil): "Use this setting"
        default: "Send to Microsoft"
        }
    }

    private func note(_ place: SpeechPlace, setup: MacStep?) -> String {
        if place == .computer { return "Some languages may be less accurate." }
        if let setup, setup.status != .done, setup.status != .unknown {
            return "Cloud transcription still needs setup on your computer."
        }
        return "Microsoft keeps no recordings."
    }

    private func save(_ value: SettingValue, to setting: Setting) {
        guard SpeechPlace(value) != nil else {
            // A place this app can't draw says what it does in Life's own words before it is chosen.
            Optional(door).change(setting, to: value) { write(value, to: setting, confirmed: $0) }
            return
        }
        // The button named what happens: that tap is his yes.
        write(value, to: setting, confirmed: true)
    }

    private func write(_ value: SettingValue, to setting: Setting, confirmed: Bool) {
        (isSaving, failure) = (true, nil)
        Task {
            let save = await settingsActions.changeSetting(setting, to: value, confirmed: confirmed)
            (failure, isSaving) = (save.refusal, false)
            if save == .saved { picked = nil }
        }
    }
}

/// Optional inline prompt shown once when computer calls are turned on without a pendant.
struct TeachVoiceInlineRow: View {
    let teach: () -> Void
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Teach Life your voice").font(.rowTitle).foregroundStyle(Palette.fg)
            Text("Optional. Record a short sample on this iPhone so Life knows which side of a call is you.")
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: Metrics.Spacing.s) {
                Button("Record sample", action: teach).buttonStyle(.pill(.filled, size: .row))
                Button("Not now", action: dismiss).buttonStyle(.pill(.quiet, size: .row))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
        .accessibilityIdentifier("calls.teachVoice.inline")
    }
}

/// Two recordings and where each one goes: a language his computer knows, and one it doesn't.
private struct SpeechPicture: View {
    let place: SpeechPlace

    private static let box = CGSize(width: 353, height: 234)
    private static let bars: [Double] = [8, 18, 28, 14, 24, 12, 6]
    private static let rows: [(language: String, y: Double)] = [("English", 58), ("Thai", 176)]

    static func spoken(_ place: SpeechPlace) -> String {
        switch place {
        case .computer: "English and Thai recordings are transcribed on your computer."
        case .someCloud: "An English recording is transcribed on your computer. A Thai one goes to Microsoft."
        case .cloud: "English and Thai recordings go to Microsoft."
        }
    }

    private func isCloud(_ row: Int) -> Bool { place == .cloud || place == .someCloud && row == 1 }

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            for (index, row) in Self.rows.enumerated() {
                for (bar, half) in Self.bars.enumerated() {
                    context.fill(
                        Path(
                            roundedRect: CGRect(x: Double(bar) * 9, y: row.y - half, width: 5, height: half * 2),
                            cornerRadius: 2.5),
                        with: .color(Palette.fg))
                }
                let end = isCloud(index) ? Self.rows[1].y : Self.rows[0].y
                var way = Path()
                way.move(to: CGPoint(x: 76, y: row.y))
                way.addCurve(
                    to: CGPoint(x: 228, y: end), control1: CGPoint(x: 160, y: row.y),
                    control2: CGPoint(x: 150, y: end))
                context.stroke(
                    way, with: .color(isCloud(index) ? ProductTile.color(.microsoft) : Palette.fg),
                    style: StrokeStyle(lineWidth: 4, lineCap: .round, dash: [3, 8]))
            }
        }
        .overlay {
            GeometryReader { space in
                let scale = space.size.width / Self.box.width
                let disc = 60 * scale
                ForEach(Self.rows, id: \.language) { row in
                    Text(row.language).font(.line).foregroundStyle(Palette.muted).fixedSize()
                        .position(x: 27 * scale, y: (row.y + 44) * scale)
                }
                LaptopPicture().frame(width: 104 * scale).position(x: 292 * scale, y: 60 * scale)
                Text("Your computer").font(.lineStrong).foregroundStyle(Palette.fg).fixedSize()
                    .position(x: 292 * scale, y: 112 * scale)
                Group {
                    ProductTile(product: .microsoft, name: "Microsoft", size: disc, isRound: true)
                        .position(x: 292 * scale, y: 176 * scale)
                    Text("Microsoft").font(.lineStrong).foregroundStyle(Palette.fg).fixedSize()
                        .position(x: 292 * scale, y: 224 * scale)
                }
                .opacity(place == .computer ? Metrics.Opacity.earlier : 1)
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .frame(maxWidth: Metrics.Settings.speech)
        .frame(maxWidth: .infinity)
        // A picture's own labels, sized to it; the page's words around it grow.
        .dynamicTypeSize(...DynamicTypeSize.large)
        .motion(Motion.morph, value: place)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Speech to text") { SpeechToTextContent().areaPreview() }
    #Preview("Speech to text, dark, some languages") {
        SpeechToTextContent().areaPreview(["voice.transcriber": #""hybrid""#]).preferredColorScheme(.dark)
    }
    #Preview("Speech to text, picking the cloud") { SpeechToTextContent(picked: .string("mai")).areaPreview() }
    #Preview("Speech to text, cloud not set up") {
        SpeechToTextContent(picked: .string("mai")).areaPreview(cloudStep: "needed")
    }
    #Preview("Speech to text, unknown") {
        SpeechToTextContent().areaPreview(unknown: ["voice.transcriber"])
    }
    #Preview("Speech to text, large text") { SpeechToTextContent().areaPreview().dynamicTypeSize(.accessibility2) }
#endif
