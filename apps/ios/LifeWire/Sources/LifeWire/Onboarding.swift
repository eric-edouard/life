import Foundation

/// The owner's pendant state, derived from whether this phone knows a pendant and whether they said they don't use one.
public enum PendantState: String, Codable, Equatable, Sendable {
    /// A known pendant exists on this phone.
    case paired
    /// Never answered, picked "Later", or forgot a pendant: pairing invitations stay visible, zero status or health alerts.
    case undecided
    /// Explicitly chose "No pendant" (and no known pendant exists): pendant UI stays hidden except one quiet "Pair a pendant" row.
    case absent

    public init(hasKnownPendant: Bool, hasNoPendant: Bool) {
        if hasKnownPendant {
            self = .paired
        } else if hasNoPendant {
            self = .absent
        } else {
            self = .undecided
        }
    }

    /// Where a widget's tap goes to pair one: only while undecided, never after "No pendant".
    public var pairingLink: URL? { self == .undecided ? URL(string: "life://open?screen=pendant/pair") : nil }
}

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
}

/// One row of "Set up your phone" (docs/design/2026-11-29-setup-permissions), in its order, and of Settings' "This phone
/// allows": what it says in each status and its choice.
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

    /// What Interruptions says while the system keeps Life from notifying him at all; nil while it can.
    public static func notificationsOff(_ status: Status, in settings: String) -> String? {
        switch status {
        case .off: "Off in \(settings), so Life can’t notify you"
        case .notAsked: "Not allowed yet, so Life can’t notify you"
        case .half, .allowed, .asked, .skipped, .limited: nil
        }
    }

    /// Whether this access still needs setup: not asked, half done, limited, or off.
    public static func isPending(_ status: Status) -> Bool { isWaiting(status) || needsSettings(status) }

    /// Whether this access is still left to do once the first run ended (Settings' setup): pending, except Location's provisional Always (`half`).
    public func isLeftToDo(_ status: Status) -> Bool {
        Self.isPending(status) && !(self == .location && status == .half)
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
        case (.location, _): "Always · Life remembers where you’ve been"
        case (.microphone, .notAsked): "Hold the mic and talk; I write what you say"
        case (.microphone, .off), (.microphone, .limited): "Off · turn on in Settings"
        case (.microphone, _): "On"
        case (.health, .notAsked): "Sleep and workouts"
        case (.health, .off), (.health, .limited): "Nothing came last night · check in Settings"
        case (.health, _): "Asked · first read tomorrow morning"
        }
    }

    /// The choice inside it, Life's pick first: its heading and each option's title and line.
    public var choices: (heading: String, options: [(title: String, line: String)])? {
        switch self {
        case .notifications:
            (
                "Your choice",
                [
                    ("Notify me, quiet during a Focus", "Then the iPhone also asks for your Focus status"),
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
                    ("Always", "Life remembers where you’ve been, even with the app closed"),
                    ("Only while the app is open", "Some places will be missing"),
                ]
            )
        case .microphone, .health: nil
        }
    }

    /// The pendant's last choice: no pendant, so no Bluetooth.
    public static let noPendant = "I don’t have one"
    public static let noPendantIndex = pendant.choices?.options.firstIndex { $0.title == noPendant } ?? 0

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
    /// The phone it was answered on (`PendantStamp`): a transfer brings the record to a new one, never what was allowed
    /// or typed there.
    public var phone: String?
    /// He explicitly saved a recording privacy choice during phone setup.
    public var hasAnsweredRecordingPrivacy: Bool?

    public init() {}

    /// The defaults key it is kept under.
    public static let key = "onboarding"

    /// The screen tab the phone sends while Life's setup question shows: mirror of `SETUP_INTERVIEW`
    /// (`apps/server/src/agent-service/main-session/main-session.ts`, the source). Words sent with it answer the setup interview.
    public static let setupInterviewTab = "setup interview"

    /// `screen` as the step asking now takes it: on its own tab while the setup interview asks and its question is on
    /// screen (`ThreadView`), else as it was: words answer only the question he sees.
    public static func screen(
        _ screen: MainSessionScreen, asking next: OnboardingStep?, isQuestionShown: Bool
    ) -> MainSessionScreen {
        guard next == .setupInterview, isQuestionShown else { return screen }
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
    /// record doesn't name; another computer knows nothing of him, so it starts over. On another phone (`phone` is its stamp;
    /// nil: it can't be told) its pages come again, what he said of himself kept.
    public mutating func begin(on computer: String? = nil, phone: String? = nil) {
        if isBegun, let phone, phone != self.phone {
            (hasCompletedFlow, page, laterPages) = (false, nil, nil)
            skippedAccesses.formIntersection(hasNoPendant ? [.pendant] : [])
        }
        // One kept by its address and now naming its key can't be told apart: the same one.
        if let known = self.computer, let computer, known != computer,
            known.contains("://") == computer.contains("://")
        {
            let hasNoPendant = hasNoPendant
            self = Onboarding()
            self.hasNoPendant = hasNoPendant
        }
        isBegun = true
        self.computer = computer ?? self.computer
        self.phone = phone ?? self.phone
    }

    /// He opens setup again from Settings: from its start, nothing left for later. It counts as finished, so closing it,
    /// or the app, never brings it back by itself.
    public mutating func reopen() {
        (hasCompletedFlow, page, laterPages) = (true, nil, nil)
    }

    /// A "Not now" from the setup before this one is a page left for later: offered at the end of the day, and asked as
    /// any other there.
    public mutating func leaveSkippedForLater() {
        for (access, page) in [
            (PhoneAccess.health, SetupPage.health), (.notifications, .notifications), (.location, .place),
        ] where skippedAccesses.remove(access) != nil {
            laterPages = (laterPages ?? []) + [page.rawValue]
        }
    }

    /// The step to ask now: the first he has not answered and the phone has no answer for; none before it begins.
    public func next(known: Set<OnboardingStep> = []) -> OnboardingStep? {
        guard isBegun else { return nil }
        return OnboardingStep.allCases.first { !answered.contains($0) && !known.contains($0) }
    }

    /// Whether the thread asks the setup interview: by itself while nothing was said yet, and after his last words when he
    /// asked for it from Settings, only when Life can answer him.
    public func asksInterview(isThreadEmpty: Bool, isAskedFor: Bool, canAnswer: Bool = true) -> Bool {
        canAnswer && next() == .setupInterview && (isThreadEmpty || isAskedFor)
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
}
