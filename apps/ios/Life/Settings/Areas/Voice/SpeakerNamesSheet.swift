import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who Life names in his recordings: one choice over a few lines that show it, and each of its three switches.
struct SpeakerNamesSheet: View {
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(ReadStore<SettingsView>.self) private var settings
    /// What he picked and Life hasn't kept yet.
    @State private var pending: SpeakerNames?
    @State private var failure: String?
    @State private var showsParts = false

    private static let parts = ["Match known voices", "Suggest names", "Show suggestions"]

    var body: some View {
        let held = SettingsMap.speakerNames.compactMap { settings.value?.setting($0) }
        let now = SpeakerNames(held)
        let shown = pending ?? now
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            TalkPicture(names: shown)
            Text("Who is speaking in your recordings?").font(.titleLight).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ChoiceSelector(
                    label: "Speaker names",
                    choices: SpeakerNames.allCases.filter { $0 != .custom || now == .custom }.map { ($0, $0.words) },
                    selection: shown
                ) { choose($0, over: held) }
                .disabled(reachability.isOutOfReach || now == nil || pending != nil)
                if now == nil, settings.value != nil {
                    Text("Unknown").font(.line).foregroundStyle(Palette.muted)
                }
                SettingsFailure(text: failure)
            }
            if settings.value == nil {
                ReadWait(state: settings[""])
            } else {
                eachPart(held, isOpen: showsParts || now == .custom)
            }
        }
        .sheetScroll { SheetHeader(title: "Speaker names", close: close) }
        .fittedSheet()
    }

    private func eachPart(_ held: [Setting], isOpen: Bool) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Button {
                Motion.animate { showsParts.toggle() }
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    SettingsRowWords(title: "Each part", detail: "Match, suggest and show", isFlagged: false)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Glyph(.fold, size: Metrics.Spacing.l).foregroundStyle(Palette.faint)
                        .rotationEffect(.degrees(isOpen ? 0 : 180))
                }
                .frame(minHeight: Metrics.Settings.row)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? "Open" : "Closed")
            if isOpen {
                ForEach(held) { setting in
                    let place = SettingsMap.speakerNames.firstIndex(of: setting.key)
                    SettingsLiveSwitch(setting: setting, title: place.map { Self.parts[$0] })
                }
            }
        }
    }

    /// Turns each switch that differs. Life asks before the first one goes off, so one "Are you sure?" covers the pick.
    private func choose(_ names: SpeakerNames, over held: [Setting]) {
        guard let isOn = names.isOn, held.count == isOn.count, names != SpeakerNames(held) else { return }
        let changes = zip(held, isOn).filter { $0.value.isOn != $1 }.map { (setting: $0, value: SettingValue.bool($1)) }
        let asks = changes.first { $0.setting.needsConfirm(to: $0.value) }
        guard let first = asks ?? changes.first else { return }
        Optional(door).change(first.setting, to: first.value) { confirmed in
            (pending, failure) = (names, nil)
            Task {
                for change in changes {
                    let save = await settingsActions.changeSetting(
                        change.setting, to: change.value, confirmed: confirmed)
                    if let why = save.refusal {
                        failure = why
                        break
                    }
                }
                pending = nil
            }
        }
    }
}

/// Three things said around him, each under the name Life would give its speaker.
private struct TalkPicture: View {
    /// Nil: Life couldn't read the setting, so nobody is named.
    let names: SpeakerNames?

    private var lines: [(name: String, isKnown: Bool, isGuess: Bool, said: String)] {
        let isNamed = names == .named || names == .suggestions
        let isGuessed = names == .suggestions
        return [
            (isNamed ? "Nadia" : "Someone", isNamed, false, "Shall we eat outside?"),
            (isGuessed ? "probably Theo" : "Someone", false, isGuessed, "I’ll bring the bread."),
            ("Someone", false, false, "Table for four?"),
        ]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ForEach(lines, id: \.said) { line in
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(line.name).font(.lineStrong)
                        .foregroundStyle(line.isKnown ? Palette.fg : line.isGuess ? Palette.ai : Palette.muted)
                    Text(line.said).font(.titleLight).foregroundStyle(Palette.fg)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.standard, value: names)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Example. " + lines.map { "\($0.name): \($0.said)" }.joined(separator: " "))
    }
}

#if DEBUG
    #Preview("Speaker names") { SpeakerNamesSheet { /* made up */  }.areaPreview() }
    #Preview("Speaker names, suggestions, dark") {
        SpeakerNamesSheet { /* made up */  }
            .areaPreview(["voiceNaming": "true", "voiceGuessesShown": "true"]).preferredColorScheme(.dark)
    }
    #Preview("Speaker names, off") { SpeakerNamesSheet { /* made up */  }.areaPreview(["voice.speakers": "false"]) }
    #Preview("Speaker names, custom") { SpeakerNamesSheet { /* made up */  }.areaPreview(["voiceNaming": "true"]) }
    #Preview("Speaker names, unknown") { SpeakerNamesSheet { /* made up */  }.areaPreview(unknown: ["voiceNaming"]) }
    #Preview("Speaker names, nothing read") { SpeakerNamesSheet { /* made up */  }.areaPreview(isRead: false) }
    #Preview("Speaker names, largest text") {
        SpeakerNamesSheet { /* made up */  }.areaPreview().dynamicTypeSize(.accessibility5)
    }
#endif
