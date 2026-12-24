import LifeWire

/// What a computer step gives him, and what he does there, in words a person would use.
enum ComputerStepWords {
    /// By step: what it gives, and his part at the computer.
    static let known: [String: (gain: String, there: String)] = [
        "ai": ("Life starts to remember.", "Choose your AI and sign in"),
        "agents": ("Agents can work for you.", "Sign in to an AI account"),
        "transcription": ("Life understands more languages.", "Choose your languages"),
        "google": ("Life reads your Gmail, Calendar and Drive.", "Sign in to Google"),
        "pair": ("Claude or ChatGPT can use your memory.", "Use the code it shows in your app"),
        "reach": ("Life answers when you are away from home.", "Choose your web address"),
        "computer_screen": ("See your computer here, and use it.", "Allow Life when your computer asks"),
        "power": ("Life keeps working with the lid closed.", "Enter your computer’s password"),
        "unlock": ("Nothing of it stays on your computer.", "Remove it there, enter your password"),
        "backup": ("Your memory survives a broken computer.", "Choose where the copy goes"),
        "permission:full_disk_access": (
            "Life reads your messages, notes and mail.", "Turn on Life under Full Disk Access"
        ),
        "permission:accessibility": ("You can use your computer from here.", "Turn on Life under Accessibility"),
        "permission:calendars": ("Life knows your day.", "Allow Life to read your calendars"),
        "permission:contacts": ("You see names, not numbers.", "Allow Life to read your contacts"),
        "permission:photos": ("You find photos by what they show.", "Allow Life to read your photos"),
        "permission:screen_recording": ("See your computer’s screen here.", "Turn on Life under Screen Recording"),
        "permission:microphone": ("Life remembers your side of a call.", "Allow Life to use the microphone"),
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

    /// Where `id` stands from what Life read (pure).
    /// - Parameters:
    ///   - isRepair: it worked before, and he came to fix it.
    ///   - didNotHold: he fixed it already, within a week (`SettingsRepairs`).
    public init(
        _ id: String, view: SettingsView?, isRepair: Bool = false, didNotHold: Bool = false, isOutOfReach: Bool
    ) {
        let step = view?.macStep(id)
        let isNetwork = id.hasPrefix("network:")
        let isLocked = view?.hostUnlock.map { $0.isLocked != false } == true
        let state: FinishStage.State =
            switch step?.status {
            case .done where view?.isStopped(id) != true: .done
            case _ where isOutOfReach: .noAnswer
            case .waiting: isLocked ? .locked : .open
            case .needed, .broken, .done: .ask
            // A messaging app's step is gone once the computer did its part, and Unlock's once it is removed.
            case nil where view != nil && (isNetwork || id == "unlock"): .done
            case .unknown, nil: .unknown
            }
        self.state = state
        let again =
            isRepair || step?.status == .broken
            ? ComputerStepWords.again(step, ai: view?.aiOverview?.memory.provider) : nil
        let name = again?.title ?? step?.label ?? "This step"
        // What is left of the old Unlock could let somebody in.
        let isUnsafe = id == "unlock" && state == .ask && view?.hostUnlock?.isUnsafe == true
        title =
            switch state {
            case .open: "Finish at your computer"
            case .locked: "Unlock your computer there"
            case .noAnswer: "No answer"
            case .done: again?.done ?? "Done"
            case .ask, .unknown, .leftOff: isUnsafe ? "Remove the rest of the old Unlock" : name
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
                isUnsafe
                    ? "Until then, your computer could open without a password."
                    : (didNotHold ? SettingsAlert.didNotHold : "")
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
        case .done, .leftOff: "Done"
        case .noAnswer: isOpening ? "Trying" : "Try again"
        case .open, .locked: isOpening ? "Opening it there" : "Open it again"
        case .ask: isOpening ? "Opening it there" : "Open it on my computer"
        }
    }
}
