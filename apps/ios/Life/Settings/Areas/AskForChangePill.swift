import LifeNavigation
import LifeUI
import SwiftUI

/// What "Ask for any change" is asked about.
struct SettingsAsk {
    /// The page he asks from, sent with his words as what was on screen (`settings/<area>`).
    let screen: String
    var prompt = "Ask for any change"
    /// Said above the examples.
    var lead: String?
    let examples: [String]
    /// Whether the A to Z list and matching settings show: not while he writes an exception.
    var findsSettings = true

    static let home = SettingsAsk(
        screen: "settings",
        examples: ["Leave me alone at dinner", "Never spend more than $10", "Make the pendant light dimmer"])
    static let interruptions = SettingsAsk(
        screen: "settings/interruptions",
        examples: [
            "Everything together at 09:00", "Always notify me about my family", "Only notify me if it’s urgent",
        ])
    static let exception = SettingsAsk(
        screen: "settings/interruptions", prompt: "When should Life act differently?",
        lead: "Say it in your own words.",
        examples: [
            "Quiet at dinner", "Quiet until I’m back from my run, unless it’s about the wedding",
            "When I say goblin, no notifications about Robin until I say castle",
        ], findsSettings: false)
    static let aiUsage = SettingsAsk(
        screen: "settings/ai-usage", examples: ["Never spend more than $10", "Build my memory with Claude"])
    static let automation = SettingsAsk(
        screen: "settings/automation", examples: ["Add to-dos without asking", "Only start what I ask for"])
}

extension SettingsArea {
    /// What the pill asks about on this area's pages one level down.
    var ask: SettingsAsk {
        switch self {
        case .pendant: .pendant
        case .phone: .phone
        case .computer: .computer
        case .interruptions: .interruptions
        case .automation: .automation
        case .aiUsage: .aiUsage
        case .privacy: .privacy
        }
    }
}

/// The choices' column beside a picture: the field stands under it, not across the page.
struct AskColumn {
    let width: CGFloat
    let trailing: CGFloat
}

/// The one way to change anything in words, floating at the foot of every Settings page.
struct AskForChangePill: View {
    let ask: SettingsAsk
    var column: AskColumn?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var scope = UUID()

    var body: some View {
        Button {
            door.open(.settingsAsk(ask), zoomFrom: zoomID(scope))
        } label: {
            Text(SettingsAsk.home.prompt).font(.titleLight).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, minHeight: Metrics.Settings.askPill, alignment: .leading)
                .padding(.horizontal, Metrics.gutter)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.control.interactive(), in: .capsule)
        .pageZoomSource(zoomID(scope))
        .accessibilityIdentifier(AID.settingsAsk)
        .frame(maxWidth: column?.width ?? 540)
        .frame(maxWidth: .infinity, alignment: column == nil ? .center : .trailing)
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, column?.trailing ?? Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
    }
}
