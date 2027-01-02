import LifeWire
import LifeNavigation

/// What a computer step gives him, and what he does there, in words a person would use.
enum ComputerStepWords {
    /// By step: what it gives, and his part at the computer.
    static let known: [String: (gain: String, there: String)] = [
        "ai": ("Life starts to remember.", "Choose your AI and sign in"),
        "agents": ("Agents can work for you.", "Sign in to an AI account"),
        "transcription": ("Life understands more languages.", "Choose your languages"),
        "google": ("Life reads your mail, calendar, tasks and contacts.", "Sign in to Google"),
        "pair": ("Claude or ChatGPT can use your memory.", "Use the code it shows in your app"),
        "reach": ("Life answers when you are away from home.", "Choose your web address"),
        "computer_screen": ("See your computer here, and use it.", "Allow Life when your computer asks"),
        "unlock": ("Unlock your computer from here.", "Allow Life in Login Items and Accessibility"),
        "power": ("Keep your computer awake.", "Choose when it stays awake"),
        "backup": ("Your memory survives a broken computer.", "Choose where the copy goes"),
        "permission:full_disk_access": (
            "Life can read protected data on your computer for the sources you choose.",
            "Turn on Life under Full Disk Access"
        ),
        "permission:accessibility": ("You can use your computer from here.", "Turn on Life under Accessibility"),
        "permission:calendars": ("Life knows your day.", "Allow Life to read your calendars"),
        "permission:contacts": ("You see names, not numbers.", "Allow Life to read your contacts"),
        "permission:photos": ("You find photos by what they show.", "Allow Life to read your photos"),
        "permission:reminders": ("Life keeps up with your reminders.", "Allow Life to read your reminders"),
        "permission:screen_recording": ("See your computer’s screen here.", "Turn on Life under Screen Recording"),
    ]

    /// What to say when it worked before: never as a first setup.
    static func again(_ step: MacStep?, ai: String?) -> (title: String, lead: String, done: String) {
        switch step?.id {
        case "ai":
            (
                "Sign in to \(ai ?? "your AI") again", "Until then, nothing new is added to your memory.",
                "Life is learning again"
            )
        case SettingsAlert.fullDiskAccess:
            (
                "Allow Full Disk Access again", "Until then, Life can’t read messages, notes and mail there.",
                "Life can read again"
            )
        default:
            (
                step?.label ?? "This step", "It worked before, then stopped. Set it up again there.",
                "\(step?.label ?? "It") works again"
            )
        }
    }

    static func chats(_ name: String) -> String { "Life reads your \(name) chats." }

    static func gain(_ step: MacStep) -> String {
        if let known = known[step.id] { return known.gain }
        if step.network != nil { return "Life reads these chats." }
        return step.caption.map { $0.hasSuffix(".") ? $0 : $0 + "." } ?? step.label
    }

    static func there(_ id: String) -> String {
        known[id]?.there ?? (id.hasPrefix("network:") ? "Finish its setup in Life" : "Finish it in Life’s window")
    }
}

/// A computer step that has no stage of its own (`FinishStage`): the same states, in the same words.
public struct ComputerStepStage: Hashable, Sendable {
    public let state: FinishStage.State
    public let title: String
    public let lead: String
    public let lines: [FinishLine]
    /// The way back to what sent him here, in every state so nothing takes its place (`DraftSignIn`).
    public let back: String?

    init(state: FinishStage.State, title: String, lead: String, lines: [FinishLine], back: String?) {
        (self.state, self.title, self.lead, self.lines, self.back) = (state, title, lead, lines, back)
    }

    /// Where `id` stands from what Life read (pure).
    /// - Parameters:
    ///   - isRepair: it worked before, and he came to fix it.
    ///   - asksAgain: it is done, and he asks to do it again (Google, to allow more).
    ///   - didNotHold: he fixed it already, within a week (`SettingsRepairs`).
    public init(
        _ id: String, view: SettingsView?, isRepair: Bool = false, asksAgain: Bool = false, didNotHold: Bool = false,
        isOutOfReach: Bool
    ) {
        let step = view?.macStep(id)
        let isNetwork = id.hasPrefix("network:")
        let isLocked = view?.hostUnlock.map { $0.isLocked != false } == true
        let state: FinishStage.State =
            switch step?.status {
            case .done where view?.isStopped(id) != true && !asksAgain: .done
            case _ where isOutOfReach: .noAnswer
            case .waiting: isLocked ? .locked : .open
            case .needed, .broken, .done: .ask
            // A messaging app's step is gone once the computer did its part.
            case nil where view != nil && isNetwork: .done
            case .unknown, nil: .unknown
            }
        self.state = state
        back = nil
        let again =
            isRepair || step?.status == .broken
            ? ComputerStepWords.again(step, ai: view?.aiOverview?.memory.configuredProvider) : nil
        let name = again?.title ?? step?.label ?? "This step"
        title =
            switch state {
            case .open: "Finish at your computer"
            case .locked: "Unlock your computer there"
            case .noAnswer: "No answer"
            case .done: again?.done ?? "Done"
            case .ask, .unknown, .leftOff: name
            }
        lead =
            switch state {
            case .open: "It is open there. Another window may cover it."
            case .locked: "It is waiting behind the lock."
            case .noAnswer: "Your computer may be asleep or offline. Wake it there, then try again."
            case .done:
                isNetwork
                    ? "Now sign in under Messaging networks, here."
                    : step.map(ComputerStepWords.gain) ?? ComputerStepWords.known[id]?.gain ?? ""
            case .unknown: "Life couldn’t read this from your computer."
            case .ask, .leftOff:
                (didNotHold ? SettingsAlert.didNotHold : "")
                    + (again?.lead ?? step.map(ComputerStepWords.gain) ?? "")
            }
        let isAsked = [.open, .locked].contains(state)
        lines =
            [.unknown, .done].contains(state)
            ? []
            : [
                FinishLine(
                    isAsked ? "This iPhone asked your computer" : "This iPhone asks your computer",
                    isAsked ? .done : state == .ask ? .now : .next),
                FinishLine(
                    ComputerStepWords.there(id), state == .open ? .now : .next,
                    note: state == .open
                        ? "This page updates by itself" : state == .locked ? "After you unlock it" : nil),
            ]
    }

    /// Nil: there is nothing to tap.
    public func button(isOpening: Bool) -> String? {
        switch state {
        case .unknown: nil
        // The way back closes the page, so this control stays what it was.
        case .done where back != nil: isOpening ? "Opening it there" : "Open it again"
        case .done, .leftOff: "Done"
        case .noAnswer: isOpening ? "Trying" : "Try again"
        case .open, .locked: isOpening ? "Opening it there" : "Open it again"
        case .ask: isOpening ? "Opening it there" : "Open it on my computer"
        }
    }
}
