import LifeNavigation
import LifeThreadState
import LifeUI
import LifeWire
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
    /// What his words are about, by name and ref, when the page is one thing's.
    var about: (name: String, ref: String?)?

    var mainSessionScreen: MainSessionScreen {
        MainSessionScreen(open: screen, tab: "settings", title: about?.name, visible: about?.ref.map { [$0] })
    }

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
    /// A sound to find or make; `place`: whose, when he asks from its own page.
    static func sound(for place: SoundPlace? = nil) -> SettingsAsk {
        SettingsAsk(
            screen: "settings/sounds", prompt: "What should it sound like?", lead: "Life can find a sound or make one.",
            examples: place == nil
                ? [
                    "Make my family’s messages sound like a marimba", "A cat meow for WhatsApp",
                    "A soft bell for reminders",
                ]
                : ["A cat meow", "Two soft knocks on wood", "Like a drop of water, but lower"],
            findsSettings: false, about: place.map { ("The sound of notifications: \($0.name)", $0.ref) })
    }
    static let aiUsage = SettingsAsk(
        screen: "settings/ai-usage", examples: ["Never spend more than $10", "Build my memory with Claude"])
    static let automation = SettingsAsk(
        screen: "settings/automation", examples: ["Add to-dos without asking", "Only start what I ask for"])
    static let preferences = SettingsAsk(
        screen: "settings/preferences",
        examples: ["Be more playful, even during technical work", "Lead with one sentence and numbered steps"])
    static let security = SettingsAsk(
        screen: "settings/security",
        examples: ["Check every word on Hey Life", "Turn off Unlock from iPhone"])
}

extension SettingsArea {
    /// What the composer asks about on this area's pages one level down.
    var ask: SettingsAsk {
        switch self {
        case .pendant: .pendant
        case .phone: .phone
        case .computer: .computer
        case .interruptions: .interruptions
        case .automation: .automation
        case .aiUsage: .aiUsage
        case .privacy: .privacy
        case .security: .security
        }
    }
}

/// The real shared `AskComposer` in place at the foot of Settings pages.
struct SettingsAskComposer: View {
    let ask: SettingsAsk
    @Binding var words: String
    var isFocused: FocusState<Bool>.Binding
    let send: (String, MainSessionRequest.Input) -> Void
    @Environment(\.readingWidth) private var readingWidth

    var body: some View {
        AskComposer(
            prompt: ask.prompt,
            text: $words,
            focused: isFocused,
            keys: Composer.keys(
                isWorking: false,
                isEditingDraft: false,
                text: words,
                filesUp: [],
                takesFiles: false,
                canSend: true
            ),
            send: send,
            stop: {},
            plus: Optional<EmptyView>.none,
            resetKey: ask.screen,
            recoveryTarget: "composer:settings:\(ask.screen)"
        )
        .font(.ownerMessage).foregroundStyle(Palette.fg)
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, Metrics.Spacing.s)
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .accessibilityIdentifier(AID.settingsAsk)
        .padding(.horizontal, readingWidth.isFinite ? Metrics.gutter : Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .readingWidth()
    }
}
