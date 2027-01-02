import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who he told Life he is, as he would introduce himself, and what Life writes about him and his people.
struct AboutYouPage: View {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    private static let language = "memoryLanguage"

    var body: some View {
        SettingsPageScaffold(title: "About you", ask: .privacy) {
            if let view = settings.value {
                if let profile = view.profile {
                    AboutYouProfile(profile: profile) { door.openSettings(.profile($0), zoom: .system) }
                } else {
                    Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
                }
                let written = PageLine.allCases.compactMap { view.setting($0.rawValue) }
                if !written.isEmpty || view.setting(Self.language) != nil {
                    SettingsGroupTitle(title: "Written by Life").padding(.top, Metrics.Spacing.s)
                }
                if written.count == PageLine.allCases.count, !written.contains(where: \.isUnavailable) {
                    WrittenPageExample(shown: PageLine.shown(in: view)).padding(.vertical, Metrics.Spacing.s)
                }
                ForEach(written) { row($0) }
                if let language = view.setting(Self.language) { row(language) }
                if !written.isEmpty { SettingsAside(text: "Each of these uses more AI.") }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await settingsActions.refreshSettings() }
    }

    @ViewBuilder private func row(_ setting: Setting) -> some View {
        if setting.control == .switch {
            SettingsLiveSwitch(
                setting: setting, detail: setting.key == PageLine.sensitive.rawValue ? "Your views and health" : nil)
        } else {
            SettingsRowButton(
                title: setting.label, detail: words(setting), id: AID.settingsRow(setting.key),
                zooming: { door.openSetting(setting, zoom: .from($0)) }
            )
        }
    }

    private func words(_ setting: Setting) -> String {
        guard setting.key == PageLine.histories.rawValue, !setting.isUnavailable else { return setting.now }
        guard case .record(let parts) = setting.value, let from = parts["from"]?.text else { return "Off" }
        return "Since \(HistoryReach.words(month: from) ?? from)"
    }
}

/// His own words, each opening its editor; what is missing asks for it.
private struct AboutYouProfile: View {
    let profile: ProfileSummary
    let edit: (ProfilePart) -> Void

    /// What fits before the page is about something else.
    private static let mostGoals = 5

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            part(.called, isSet: profile.called != nil) {
                Text(profile.called ?? "Your name").font(.settingsState)
            }
            part(.about, isSet: profile.about != nil) {
                Text(profile.about ?? "Who are you? A line or two is enough.").font(.titleLight)
            }
            part(.goals, label: "Goals", isSet: !profile.goals.isEmpty) { goals }
            part(.languages, label: "You speak", isSet: !profile.languages.isEmpty) { languages }
            part(.mayKeep, label: "What Life may keep", isSet: profile.mayKeep != nil) {
                Text(profile.mayKeep ?? "Anything Life should not keep?").font(.titleLight)
            }
        }
    }

    private func part(
        _ part: ProfilePart, label: String? = nil, isSet: Bool, @ViewBuilder content: () -> some View
    ) -> some View {
        Button {
            edit(part)
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let label { Text(label).font(.line).foregroundStyle(Palette.muted) }
                content().foregroundStyle(isSet ? Palette.fg : Palette.muted)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Edits \(part.title.lowercased())")
        .accessibilityIdentifier(AID.settingsSection("privacy.profile.\(part.rawValue)"))
    }

    @ViewBuilder private var goals: some View {
        if profile.goals.isEmpty {
            Text("What are you working towards?").font(.titleLight)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                ForEach(Array(profile.goals.prefix(Self.mostGoals).enumerated()), id: \.element.id) { index, goal in
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                        Text("\(index + 1)").font(.titleLight).foregroundStyle(Palette.faint)
                        Text(goal.text).font(.rowTitle)
                    }
                }
                let more = profile.goals.count - Self.mostGoals
                if more > 0 { Text("\(more) more").font(.line).foregroundStyle(Palette.muted) }
            }
        }
    }

    @ViewBuilder private var languages: some View {
        if profile.languages.isEmpty {
            Text("Which languages do you speak?").font(.titleLight)
        } else {
            FlowLayout(spacing: Metrics.Spacing.s, rowSpacing: Metrics.Spacing.s) {
                ForEach(profile.languages, id: \.self) { code in
                    Text(name(code)).font(.bodyStrong)
                        .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.compact)
                        .pillFill(Palette.tint)
                }
            }
        }
    }

    /// He typed a code; a word he typed instead stays as it is.
    private func name(_ code: String) -> String {
        guard let name = Locale.current.localizedString(forLanguageCode: code) else { return code }
        return name.prefix(1).uppercased() + name.dropFirst()
    }
}

/// What each of Life's switches adds to a page, by its key.
private enum PageLine: String, CaseIterable {
    case person = "personal.personas"
    case between = "personal.relationships"
    case histories = "personal.histories"
    case sensitive = "personal.aboutMe"

    var words: String {
        switch self {
        case .person: "Answers late, and always kindly."
        case .between: "You cook together most Sundays."
        case .histories: "September: you planned the kitchen."
        case .sensitive: "You sleep badly before deadlines."
        }
    }

    static func shown(in view: SettingsView) -> [PageLine] {
        allCases.filter { line in
            guard let value = view.setting(line.rawValue)?.value else { return false }
            if case .record = value { return true }
            return value.isOn
        }
    }
}

/// A made-up page as Life would write it with what is on now: a line comes and goes with its switch.
private struct WrittenPageExample: View {
    let shown: [PageLine]

    var body: some View {
        let about = shown.filter { $0 != .sensitive }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(alignment: .firstTextBaseline) {
                Text("Nadia").font(.settingsFigure)
                Spacer(minLength: Metrics.Spacing.s)
                Text("Example").font(.line).foregroundStyle(Palette.muted)
            }
            ForEach(about, id: \.self) { line in
                Text(line.words).font(.titleLight).transition(.opacity)
            }
            if about.isEmpty {
                Text("Only facts, like dates and places").font(.titleLight).foregroundStyle(Palette.muted)
                    .transition(.opacity)
            }
            if shown.contains(.sensitive) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("You").font(.settingsFigure)
                    Text(PageLine.sensitive.words).font(.titleLight)
                }
                .padding(.top, Metrics.Spacing.s)
                .transition(.opacity)
            }
        }
        .foregroundStyle(Palette.fg)
        .fixedSize(horizontal: false, vertical: true)
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.sheet, style: .continuous))
        .motion(Motion.standard, value: shown)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("An example of the pages Life writes")
        .accessibilityValue(
            shown.isEmpty ? "Only facts, like dates and places" : shown.map(\.words).joined(separator: " ")
        )
        .accessibilityAddTraits(.isImage)
    }
}

#if DEBUG
    #Preview("About you") { PrivacyPreview { AboutYouPage() } }
    #Preview("About you, long, dark") { PrivacyPreview(.long) { AboutYouPage() }.preferredColorScheme(.dark) }
    #Preview("About you, empty") { PrivacyPreview(.empty) { AboutYouPage() } }
    #Preview("About you, unknown") { PrivacyPreview(.unknown) { AboutYouPage() } }
    #Preview("About you, large text") { PrivacyPreview { AboutYouPage() }.dynamicTypeSize(.accessibility3) }
#endif
