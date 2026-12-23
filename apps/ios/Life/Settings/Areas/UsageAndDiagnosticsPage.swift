import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life's developer receives: three switches, what each sends, and what never goes.
struct UsageAndDiagnosticsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door

    /// Each switch in plain words: under its name, once it is on, and a made-up report of its kind.
    private static let reports: [String: (caption: String, shared: String, example: String?)] = [
        "reporting.diagnostics": ("Crashes and what kind of error", "Kinds of errors", "Sync failed, twice"),
        "reporting.analytics": ("When you ask or search, never the words", "Which features you use", nil),
        "reporting.setup": ("Which step works or stalls", "How setup went", "Setup finished in 9 minutes"),
    ]

    var body: some View {
        SettingsPageScaffold(
            title: "Usage and diagnostics", question: "What can Life’s developer see?", ask: .privacy
        ) {
            if let view = settingsRead.value {
                let settings = DataRecipient.reportKeys.compactMap(view.setting)
                ForEach(settings) { setting in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        LiveSettingRow(setting: setting, look: .line)
                        if let caption = Self.reports[setting.key]?.caption {
                            Text(caption).font(.line).foregroundStyle(Palette.muted)
                        }
                    }
                    .padding(.bottom, Metrics.Spacing.s)
                }
                let on = settings.filter { !$0.isUnavailable && $0.value.isOn }.compactMap { Self.reports[$0.key] }
                if settings.isEmpty {
                    Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
                } else if !on.isEmpty {
                    SettingsGroupTitle(title: "Shared now")
                    ReceivedList(items: on.map(\.shared) + ["Your internet address and a random ID"])
                    let examples = on.compactMap(\.example)
                    if !examples.isEmpty { SharedExample(quotes: examples) }
                }
                NotShared(what: "Names, messages, recordings")
                Button("Send a problem report") { door.open(.settingsAsk(.problemReport)) }
                    .buttonStyle(.pill(.quiet)).disabled(life.isOutOfReach)
                    .padding(.top, Metrics.Spacing.l)
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
    }
}

extension SettingsAsk {
    static let privacy = SettingsAsk(
        screen: "settings/privacy", examples: ["Stop sharing diagnostics", "Hide my photos"])
    /// Life drafts the report as a card he sends himself: nothing goes from here.
    static let problemReport = SettingsAsk(
        screen: "settings/privacy", prompt: "Report a problem",
        lead: "Say what went wrong. Life writes a report to its developer, and you read it before you send it.",
        examples: ["Report to Life’s developer that sync keeps failing"], findsSettings: false)
}

#if DEBUG
    #Preview("Diagnostics") { PrivacyPreview { UsageAndDiagnosticsPage() } }
    #Preview("Diagnostics, off") { PrivacyPreview(.empty) { UsageAndDiagnosticsPage() } }
    #Preview("Diagnostics, unknown") { PrivacyPreview(.unknown) { UsageAndDiagnosticsPage() } }
#endif
