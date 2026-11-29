import Foundation

/// One thing the first pairing asks: a permission the phone prompts for, the pendant, his messaging apps, or the setup
/// interview that ends it.
public enum OnboardingStep: String, Codable, CaseIterable, Sendable {
    case notifications, location, bluetooth, microphone, health, pendant, messaging, setupInterview

    /// Whether the system's own prompt follows, and his answer to it is the phone's. A case added here is no permission
    /// until it says so.
    public var isPermission: Bool {
        switch self {
        case .notifications, .location, .bluetooth, .microphone, .health: true
        case .pendant, .messaging, .setupInterview: false
        }
    }

    /// Why he would want it.
    public var why: String {
        switch self {
        case .notifications: "I find what needs you while you’re busy."
        case .location:
            "Then “where was I on Tuesday?” has an answer, and a reminder can wait until you’re home."
        case .bluetooth: "Your pendant talks to your phone over Bluetooth."
        case .microphone: "Hold the microphone and just talk to me."
        case .health: "Sleep and workouts tell me how your days really go."
        case .pendant: "A pendant hears your day, so you never take notes."
        case .messaging: "So I can read your chats and draft your replies:"
        case .setupInterview:
            "Tell me what’s going on in your life right now: what you’re working on, who matters, what you want this year."
        }
    }

    /// What it asks, above the two pills.
    public var question: String {
        switch self {
        case .notifications: "Can I tell you when something needs you?"
        case .location: "Can I know where you are?"
        case .bluetooth: "Can I look for your pendant?"
        case .microphone: "Can I hear you when you hold to talk?"
        case .health: "Can I read your Health?"
        case .pendant: "Do you have one?"
        case .messaging: "which of these do you use?"
        case .setupInterview: "Just talk."
        }
    }

    /// The filled pill's word: none is drawn for the setup interview, which has only its Later (`OnboardingView`);
    /// "Talk" keeps it total.
    public var answer: String {
        switch self {
        case .notifications, .location, .bluetooth, .microphone, .health: "Allow"
        case .pendant: "Omi"
        case .messaging: "Connect"
        case .setupInterview: "Talk"
        }
    }

    /// The quiet pill's word: Not now for the pendant, Later for the rest.
    public var later: String { self == .pendant ? "Not now" : "Later" }

    /// What Settings says once he left it.
    public var leftTitle: String {
        switch self {
        case .notifications: "Let Life tell you when something needs you"
        case .location: "Let Life know where you are"
        case .bluetooth: "Let Life look for your pendant"
        case .microphone: "Let Life hear you when you hold to talk"
        case .health: "Let Life read your Health"
        case .pendant: "Pair your pendant"
        case .messaging: "Connect your messaging apps"
        case .setupInterview: "Tell Life what’s going on"
        }
    }

    /// What Life says once he allowed it, where it answers.
    public var thanks: String? {
        self == .notifications ? "Thanks. I only tell you when something needs you." : nil
    }
}

/// What he answered at the first pairing, kept on the phone as one value (`Onboarding.key`).
public struct Onboarding: Codable, Equatable, Sendable {
    /// A first pairing began it.
    public var isBegun = false
    /// The steps he answered, in the order he met them, each once.
    public var answered: [OnboardingStep] = []
    /// The ones he left: Later, or Not now.
    public var left: [OnboardingStep] = []

    public init() {}

    /// The defaults key it is kept under.
    public static let key = "onboarding"

    /// The screen tab the phone sends while Life's setup question shows: mirror of `SETUP_INTERVIEW`
    /// (`apps/server/src/desk/main-session.ts`, the source). Words sent with it answer the setup interview.
    public static let setupInterviewTab = "setup interview"

    /// `screen` as the step asking now takes it: on its own tab while the setup interview asks and the opening screen
    /// shows, else as it was. The question is drawn on the opening screen (`ThreadView.openingRows`), so words answer it
    /// only while that screen shows.
    public static func screen(
        _ screen: MainSessionScreen, asking next: OnboardingStep?, isOpeningShown: Bool
    ) -> MainSessionScreen {
        guard next == .setupInterview, isOpeningShown else { return screen }
        return MainSessionScreen(open: screen.open, tab: setupInterviewTab, visible: screen.visible)
    }

    /// What he answered so far; a value missing or unreadable reads as nothing answered yet.
    public static func read(_ defaults: UserDefaults) -> Onboarding {
        guard let data = defaults.data(forKey: key) else { return Onboarding() }
        return (try? JSONDecoder().decode(Onboarding.self, from: data)) ?? Onboarding()
    }

    public func save(_ defaults: UserDefaults) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults.set(data, forKey: Self.key)
    }

    /// A first pairing began it.
    public mutating func begin() { isBegun = true }

    /// The step to ask now: the first he has not answered and the phone has no answer for; none before it begins.
    public func next(known: Set<OnboardingStep>) -> OnboardingStep? {
        guard isBegun else { return nil }
        return OnboardingStep.allCases.first { !answered.contains($0) && !known.contains($0) }
    }

    /// His answer to `step`: Later or Not now is `isLeft`.
    public mutating func answer(_ step: OnboardingStep, isLeft: Bool) {
        if !answered.contains(step) { answered.append(step) }
        if isLeft {
            if !left.contains(step) { left.append(step) }
        } else {
            left.removeAll { $0 == step }
        }
    }

    /// Asks `step` again now, as if he had not answered it.
    public mutating func ask(again step: OnboardingStep) {
        answered.removeAll { $0 == step }
        left.removeAll { $0 == step }
    }

    /// The ones he left that the phone still has no answer for, in the order he met them.
    public func shownLeft(known: Set<OnboardingStep>) -> [OnboardingStep] {
        OnboardingStep.allCases.filter { left.contains($0) && !known.contains($0) }
    }

    /// The steps the phone already has an answer for, never asked: the permissions iOS was asked (`asked`), a pendant
    /// it knows, and messaging once nothing is left to connect from the phone, or when Life's list could not be read
    /// (nil), so an empty box is never asked; a later launch reads it again. The setup interview is never known: only he
    /// answers it, or leaves it.
    public static func known(
        asked: Set<OnboardingStep>, hasPendant: Bool, messaging: [Integration]?
    ) -> Set<OnboardingStep> {
        var known = asked.filter(\.isPermission)
        if hasPendant { known.insert(.pendant) }
        if !(messaging?.contains(where: { $0.isSignedInFromPhone && !$0.isOn }) ?? false) { known.insert(.messaging) }
        return known
    }

    /// What he reads first: what Life already reads on his Mac, at most three names in his order.
    public static func introduction(reading sources: [String]) -> String {
        let names = sources.prefix(3).map { $0.lowercased() }
        guard let first = names.first else { return "I’m on your Mac now." }
        let joined =
            switch names.count {
            case 1: first
            case 2: "\(first) and \(names[1])"
            default: names.dropLast().joined(separator: ", ") + " and " + (names.last ?? first)
            }
        return "I’m on your Mac now, reading your \(joined)."
    }

    public static let leaveAny = "A few things so I can help. You can leave any of them."
    public static let allOnPhone = "That’s all I need on your phone."
    public static let waits = "Sure. It waits with the rest, never a reminder."
    public static let leftLine = "From setup · Later"
    public static let pressButton = "Press its button once and keep it close."
    public static let keeps = "From now on I keep what it hears, and you can pause it any time from its dot, up there."
    public static let chatsArrive = "Done. Your chats arrive over the next hour."
    public static let sendNever = "Nothing is sent in your name unless you say Send."
}
