import Foundation

/// What the first pairing asks after the phone's setup list (`PhoneAccess`): the setup interview that ends it.
public enum OnboardingStep: String, Codable, CaseIterable, Sendable {
    case setupInterview

    /// Why he would want it.
    public var why: String {
        switch self {
        case .setupInterview:
            "Tell me who matters most right now, what you’re working on, and one thing you’d love off your plate today."
        }
    }

    /// What it asks.
    public var question: String {
        switch self {
        case .setupInterview: "Just talk. I’ll remember and help."
        }
    }

    /// What the thread says once he left it.
    public var leftTitle: String {
        switch self {
        case .setupInterview: "Tell Life what’s going on"
        }
    }
}

/// One row of "Set up your phone" (docs/design/2026-11-29-setup-permissions), in its order, and of Settings' "This phone
/// allows": what it says in each status, why, its example's words, its choice, and how to change it in iOS Settings.
public enum PhoneAccess: String, Codable, CaseIterable, Sendable {
    case notifications, pendant, location, microphone, health

    /// Where a row stands. `half`: While Using granted while Always was asked, iOS's provisional Always, which iOS asks
    /// to upgrade later. `asked`: Health, whose refusal iOS hides. `skipped`: he has no pendant.
    public enum Status: Equatable, Sendable {
        case notAsked, half, allowed, asked, skipped, off
        case limited(Limit)
    }

    /// What a limited access lacks, each with its one fix.
    public enum Limit: Sendable { case quiet, whileOpen, approximate }

    /// A status as a phone change says it (`LifeThread.noteState`); skipped is the pendant's alone, read as not asked.
    public static func phoneChangeOf(_ status: Status) -> PhoneChange.Value {
        switch status {
        case .notAsked, .skipped: .notAsked
        case .half: .half
        case .allowed: .allowed
        case .asked: .asked
        case .off: .off
        case .limited(.quiet): .quiet
        case .limited(.whileOpen): .whileOpen
        case .limited(.approximate): .approximate
        }
    }

    public var title: String {
        switch self {
        case .notifications: "Notifications"
        case .pendant: "Your pendant"
        case .location: "Location, always"
        case .microphone: "Microphone"
        case .health: "Apple Health"
        }
    }

    /// The setup page's heading: the row's title, but location's says only "Location" (its choices say Always).
    public var setupTitle: String { self == .location ? "Location" : title }

    /// The setup page's line under its heading.
    public var setupLead: String {
        switch self {
        case .notifications: "Only for things that need you:\na reply, a payment, or when to leave."
        case .pendant: "Pick yours to pair over Bluetooth."
        case .location: "Tags conversations with where\nthey happened."
        case .microphone: "Hold the mic in the bar to talk.\nOnly your words are kept."
        case .health: "Sleep and workouts, read only.\nLife never writes to Health."
        }
    }

    /// The setup page's button, before, while and once it is asked; `pendant`, the one picked (`pendantName`).
    public func setupButton(pendant: String) -> String {
        switch self {
        case .notifications: "Allow notifications"
        case .pendant: "Pair \(pendant)"
        case .location: "Allow location"
        case .microphone: "Allow microphone"
        case .health: "Connect Apple Health"
        }
    }

    public func setupBusy(pendant: String) -> String {
        switch self {
        case .pendant: "Looking for \(pendant)…"
        case .health: "Connecting…"
        default: "Allowing…"
        }
    }

    public func setupDone(pendant: String) -> String {
        switch self {
        case .pendant: "\(pendant) paired"
        case .health: "Connected"
        case .location: "Location allowed"
        default: "Allowed"
        }
    }

    /// The pendant model a choice index names, without matching display text.
    public enum PendantPick: Equatable, Sendable {
        case omi
        case limitless
    }

    public static func pendantPick(_ pick: Int) -> PendantPick? {
        switch pick {
        case 0: .omi
        case 1: .limitless
        default: nil
        }
    }

    /// The pendant picked among `choices`, by the first word of its title ("Limitless Pendant" pairs as "Limitless");
    /// the first one while none is.
    public static func pendantName(pick: Int) -> String {
        let options = pendant.choices?.options ?? []
        let picked = pick != noPendantIndex && options.indices.contains(pick) ? options[pick] : options.first
        return picked.map { String($0.title.prefix { $0 != " " }) } ?? ""
    }

    /// The row's button before it was asked.
    public var allow: String { self == .pendant ? "Pair" : "Allow" }

    /// Whether the row still waits on him: not asked, or half done.
    public static func isWaiting(_ status: Status) -> Bool { status == .notAsked || status == .half }

    /// Whether the row's button is Settings: limited, or off.
    public static func needsSettings(_ status: Status) -> Bool {
        if case .limited = status { return true }
        return status == .off
    }

    /// What Interruptions says while iOS keeps Life from notifying him at all; nil while it can.
    public static func notificationsOff(_ status: Status) -> String? {
        switch status {
        case .off: "Off in iPhone Settings, so Life can’t notify you"
        case .notAsked: "Not allowed yet, so Life can’t notify you"
        case .half, .allowed, .asked, .skipped, .limited: nil
        }
    }

    /// Whether this access still needs setup: not asked, half done, limited, or off.
    public static func isPending(_ status: Status) -> Bool { isWaiting(status) || needsSettings(status) }

    /// Whether this access still shows on the post-flow setup card: pending, except Location's provisional Always (`half`).
    public func isShownInCard(_ status: Status) -> Bool {
        Self.isPending(status) && !(self == .location && status == .half)
    }

    /// What is still left on the setup card: shown there, and not `done` (approved this sitting). The one count both the
    /// folded row ("2 things left") and the open card read, so the row never opens on "You're all set".
    public static func left(
        _ accesses: [PhoneAccess], status: (PhoneAccess) -> Status, done: Set<PhoneAccess>
    ) -> [PhoneAccess] {
        accesses.filter { $0.isShownInCard(status($0)) && !done.contains($0) }
    }

    /// The line under the title. `paired`: what the pendant says once paired ("battery 92%").
    public func line(_ status: Status, paired: String? = nil) -> String {
        switch (self, status) {
        case (.notifications, .notAsked): "Tell you when something needs you"
        case (.notifications, .limited): "Delivered quietly · turn on Banners"
        case (.notifications, .off): "Off · turn on in Settings"
        case (.notifications, _): "On · quiet during a Focus"
        case (.pendant, .notAsked), (.pendant, .half): "Keeps what it hears on this iPhone"
        case (.pendant, .skipped): "No pendant · skipped"
        case (.pendant, .off), (.pendant, .limited): "Bluetooth off · turn on in Settings"
        case (.pendant, _): ["Paired", paired].compactMap { $0 }.joined(separator: " · ")
        case (.location, .notAsked): "iPhone asks twice: “While Using”, then “Always”"
        case (.location, .half): "Half done · when iPhone asks again, tap “Change to Always Allow”"
        case (.location, .limited(.approximate)): "Approximate only · turn on Precise Location"
        case (.location, .limited): "Only while the app is open · choose Always"
        case (.location, .off): "Off · choose Always in Settings"
        case (.location, _): "Always · each conversation gets its place"
        case (.microphone, .notAsked): "Hold the mic and talk; I write what you say"
        case (.microphone, .off), (.microphone, .limited): "Off · turn on in Settings"
        case (.microphone, _): "On"
        case (.health, .notAsked): "Sleep and workouts"
        case (.health, .off), (.health, .limited): "Nothing came last night · check in Settings"
        case (.health, _): "Asked · first read tomorrow morning"
        }
    }

    /// Concise single-line subtitle for compact setup layouts.
    public func shortLine(_ status: Status, paired: String? = nil) -> String {
        switch (self, status) {
        case (.notifications, .notAsked): "Only when something needs you"
        case (.pendant, .notAsked), (.pendant, .half): "Records your day over Bluetooth"
        case (.location, .notAsked): "Places for your conversations"
        case (.microphone, .notAsked): "Hold the mic to talk"
        case (.health, .notAsked): "Sleep and workouts"
        default: line(status, paired: paired)
        }
    }

    /// What Life does with it, the first line under Why?.
    public var why: String {
        switch self {
        case .notifications: "I buzz only for what needs you: a reply, a payment, a time to leave. The rest waits here."
        case .pendant: "A pendant hears your day, so you never take notes. Your phone reaches it over Bluetooth."
        case .location: "Each conversation gets the place it happened, and “where was I on Tuesday?” has an answer."
        case .microphone:
            "Hold the mic in the field below, talk, let go: I write what you say. Only the words are kept."
        case .health: "Sleep and workouts tell me how your days really go. Read only: I never write to Health."
        }
    }

    /// The choice inside it, Life's pick first: its heading and each option's title and line.
    public var choices: (heading: String, options: [(title: String, line: String)])? {
        switch self {
        case .notifications:
            (
                "Your choice",
                [
                    ("Notify me, quiet during a Focus or a call", "Then the iPhone also asks for your Focus status"),
                    ("Notify me only", "I may buzz during a Focus"),
                ]
            )
        case .pendant:
            (
                "Which one?",
                [
                    ("Omi", "The round one"), ("Limitless Pendant", "The small square one"),
                    (Self.noPendant, "No Bluetooth needed"),
                ]
            )
        case .location:
            (
                "Your choice",
                [
                    ("Always", "Every conversation gets its place, even with the app closed"),
                    ("Only while the app is open", "Most pendant conversations get no place"),
                ]
            )
        case .microphone, .health: nil
        }
    }

    /// The pendant's last choice: no pendant, so no Bluetooth.
    public static let noPendant = "I don’t have one"
    public static let noPendantIndex = pendant.choices?.options.firstIndex { $0.title == noPendant } ?? 0

    /// Location's two iPhone prompts, what to tap on each.
    public static let twice = [
        "First, now: **Allow While Using App**", "Then, when it asks again: **Change to Always Allow**",
    ]

    /// Health's note before it is asked.
    public var note: String? {
        self == .health ? "The iPhone never tells an app what you refused, so I’ll know tomorrow morning." : nil
    }

    /// How to change it from iOS Settings, after "Tap Settings on the row".
    public func fix(_ status: Status) -> [String] {
        let steps: [String] =
            switch (self, status) {
            case (.notifications, _):
                ["Tap **Notifications**", "Turn on **Allow Notifications**, **Lock Screen** and **Banners**"]
            case (.pendant, _): ["Turn on **Bluetooth**"]
            case (.location, .limited(.approximate)): ["Tap **Location**", "Turn on **Precise Location**"]
            case (.location, _): ["Tap **Location**", "Choose **Always**"]
            case (.microphone, _): ["Turn on **Microphone**"]
            case (.health, _): ["Tap **Health**, then **Data Access**", "Tap **Life**, then **Turn On All**"]
            }
        return ["Tap **Settings** on the row"] + steps
    }

    /// The pendant's row: paired, Bluetooth refused, skipped, or not asked yet.
    public static func pendant(hasPendant: Bool, bluetooth: Status, hasNone: Bool) -> Status {
        if hasPendant { return .allowed }
        if hasNone { return .skipped }
        return bluetooth == .off ? .off : .notAsked
    }
}

/// What he answered at the first pairing, kept on the phone as one value (`Onboarding.key`).
public struct Onboarding: Codable, Equatable, Sendable {
    /// A first pairing began it.
    public var isBegun = false
    /// The dedicated screen-by-screen onboarding flow finished (or was skipped to the thread).
    public var hasCompletedFlow = false
    /// The steps he answered, in the order he met them, each once.
    public var answered: [OnboardingStep] = []
    /// The ones he left: Later.
    public var left: [OnboardingStep] = []
    /// He has no pendant: its row reads skipped.
    public var hasNoPendant = false
    /// Phone accesses explicitly dismissed/skipped by the owner (still editable anytime in Settings).
    public var skippedAccesses: Set<PhoneAccess> = []
    /// The setup pages he left for later, by name. Optional, like all that follows: a record from before them still reads.
    public var laterPages: [String]?
    /// The setup page he was on, to come back to.
    public var page: String?
    /// The computer it was set up with: its key, or its address where it has none.
    public var computer: String?

    public init() {}

    /// The defaults key it is kept under.
    public static let key = "onboarding"

    /// The screen tab the phone sends while Life's setup question shows: mirror of `SETUP_INTERVIEW`
    /// (`apps/server/src/agent-service/main-session/main-session.ts`, the source). Words sent with it answer the setup interview.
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

    /// The screen-by-screen flow shows from the first pairing until it says "You’re all set" (`hasCompletedFlow`), never
    /// unmounted earlier by what the permissions say.
    public var showsFlow: Bool { isBegun && !hasCompletedFlow }

    /// A pairing with `computer` began it. Once finished it never runs again for the same computer, nor for one an older
    /// record doesn't name; another computer knows nothing of him, so it starts over.
    public mutating func begin(on computer: String? = nil) {
        if let known = self.computer, let computer, known != computer {
            let hasNoPendant = hasNoPendant
            self = Onboarding()
            self.hasNoPendant = hasNoPendant
        }
        isBegun = true
        self.computer = computer ?? self.computer
    }

    /// The step to ask now: the first he has not answered and the phone has no answer for; none before it begins.
    public func next(known: Set<OnboardingStep> = []) -> OnboardingStep? {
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
    public func shownLeft(known: Set<OnboardingStep> = []) -> [OnboardingStep] {
        OnboardingStep.allCases.filter { left.contains($0) && !known.contains($0) }
    }

    /// Steps still unfinished: not known by the phone and either unasked or deferred with Later.
    public func pendingSteps(known: Set<OnboardingStep> = []) -> [OnboardingStep] {
        guard isBegun else { return [] }
        return OnboardingStep.allCases.filter {
            !known.contains($0) && (!answered.contains($0) || left.contains($0))
        }
    }

    /// What he reads first: what Life already reads on his computer, at most three names in his order.
    public static func introduction(reading sources: [String]) -> String {
        let names = sources.prefix(3).map { $0.lowercased() }
        guard let first = names.first else { return "I’m on your computer now." }
        let joined =
            switch names.count {
            case 1: first
            case 2: "\(first) and \(names[1])"
            default: names.dropLast().joined(separator: ", ") + " and " + (names.last ?? first)
            }
        return "I’m on your computer now, reading your \(joined)."
    }

    /// "Five things so I can help; leave any of them.": the setup list's count, spelled.
    public static func leaveAny(_ count: Int) -> String {
        let spell = NumberFormatter()
        spell.numberStyle = .spellOut
        spell.locale = Locale(identifier: "en")
        let word = (spell.string(from: count as NSNumber) ?? "\(count)").capitalized
        return "\(word) \(count == 1 ? "thing" : "things") so I can help; leave any of them."
    }
    public static let setUpPhone = "Set up your phone"
    public static let allOnPhone = "That’s all I need on your phone."
    public static let leftLine = "From setup · Later"
}
