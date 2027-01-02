import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life's developer receives: three switches, each with a line of what it sends, and what never goes.
struct UsageAndDiagnosticsPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    /// Each switch in plain words, and one thing it really sends (`core/developer-reporting.ts`).
    private static let reports: [String: (detail: String, sent: String)] = [
        "reporting.diagnostics": ("Crashes and what kind of error", "An update failed"),
        "reporting.analytics": (
            "When you ask or search, and how phone setup, sync and updates go. Never the words.", "Asked a question"
        ),
        "reporting.setup": ("Which setup step on your computer works or stalls", "Setup finished in 9 minutes"),
    ]

    var body: some View {
        SettingsPageScaffold(
            title: "Usage and diagnostics", question: "What can Life’s developer see?", ask: .privacy
        ) {
            if let view = settingsRead.value {
                let settings = DataRecipient.reportKeys.compactMap(view.setting)
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    ForEach(settings) { setting in
                        if let report = Self.reports[setting.key] {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                                SettingsLiveSwitch(setting: setting, detail: report.detail)
                                if !setting.isUnavailable {
                                    SentReportLine(words: report.sent, isOn: setting.value.isOn)
                                }
                            }
                        }
                    }
                }
                SettingsAside(text: note(settings))
                let reportSource = zoomID(zoomScope, "problemReport")
                Button("Send a problem report") {
                    door.open(.settings(.ask(.problemReport)), zoom: .from(reportSource))
                }
                .buttonStyle(.pill(.quiet)).disabled(reachability.isOutOfReach)
                .pageZoomSource(reportSource)
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
    }

    private func note(_ settings: [Setting]) -> String {
        if settings.contains(where: { !$0.isUnavailable && $0.value.isOn }) {
            return
                "Earlier versions turned these switches on automatically. Reports go to Life’s developer through PostHog EU, which sees your IP address and a random ID per switch. No names, messages or recordings."
        }
        let isKnown = settings.count == DataRecipient.reportKeys.count && !settings.contains(where: \.isUnavailable)
        return isKnown ? "Developer reporting is off." : "Life couldn’t say what is sent."
    }
}

/// One thing a switch sends, as a quote; struck through while it is off.
private struct SentReportLine: View {
    let words: String
    let isOn: Bool

    var body: some View {
        Text("Sends “\(words)”").strikethrough(!isOn).font(.rowTitle).foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, Metrics.Spacing.content)
            .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: Metrics.Settings.quoteRule) }
            .opacity(isOn ? 1 : Metrics.Opacity.faded)
            .motion(Motion.standard, value: isOn)
            .accessibilityLabel(isOn ? "Sends “\(words)”" : "Doesn’t send “\(words)”")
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
