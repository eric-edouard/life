import LifeWire

/// What only his computer can finish, as the step it opens there (`MacStep.id`).
public enum FinishStep: String, Hashable, Sendable, CaseIterable {
    case unlock
    case neverSleep = "power"
    case backup
    case screen = "computer_screen"

    /// The switch it stands behind.
    var setting: String {
        switch self {
        case .unlock: SettingsMap.unlockFromPhone
        case .neverSleep: "host.neverSleep"
        case .backup: "backup"
        case .screen: SettingsMap.screenOnPhone
        }
    }
}

/// One line of a setup's steps: what happens, and how far it is.
public struct FinishLine: Hashable, Sendable {
    public enum Mark: Hashable, Sendable { case done, now, next, failed }

    public let words: String
    public let mark: Mark
    public var note: String?

    init(_ words: String, _ mark: Mark, note: String? = nil) {
        (self.words, self.mark, self.note) = (words, mark, note)
    }
}

/// "Finish at your computer": what the phone can say while a Life window waits there. Its three steps are the same, in
/// the same order, whatever the computer does (the owner, 23 Dec 2026).
public struct FinishStage: Hashable, Sendable {
    public enum State: Hashable, Sendable, CaseIterable {
        case unknown
        /// No window waits there: his tap opens it.
        case ask
        case open
        /// The window waits behind the lock.
        case locked
        case noAnswer
        case done

        /// Something can still change there by itself, so it is read again.
        public var isWaiting: Bool { [.open, .locked, .noAnswer].contains(self) }
    }

    public let step: FinishStep
    public let state: State
    /// This iPhone did its own part: the key is there, or the window was asked for.
    public let hasAsked: Bool
    /// A backup already set that stopped: another window opens for it.
    public let isRepair: Bool

    public init(_ step: FinishStep, state: State, hasAsked: Bool = false, isRepair: Bool = false) {
        (self.step, self.state, self.hasAsked, self.isRepair) = (step, state, hasAsked, isRepair)
    }

    /// Where `step` stands from what Life read (pure).
    public init(_ step: FinishStep, view: SettingsView?, unlock: UnlockState, isOutOfReach: Bool) {
        let status = view?.macStep(step.rawValue)?.status
        let isOn = view?.setting(step.setting).map { !$0.isUnavailable && $0.value.isOn } == true
        // Never sleep's step is granted for good and a paused backup is set: neither says it is on.
        let isDone = step == .unlock ? unlock == .ready : status == .done && isOn
        let isOpen = status == .waiting
        var hasKey = false
        if case .approveOnComputer = unlock { hasKey = true }
        self.init(
            step,
            state: isDone
                ? .done
                : isOutOfReach
                    ? .noAnswer
                    : isOpen
                        ? (view?.hostUnlock?.isLocked == true ? .locked : .open)
                        : status == nil || status == .unknown ? .unknown : .ask,
            hasAsked: isOpen || step == .unlock && hasKey, isRepair: step == .backup && isOn)
    }

    public var window: FinishWindow { .of(step, isRepair: isRepair) }

    /// The key went, but its window isn't open.
    private var isKeyWaiting: Bool { step == .unlock && hasAsked }

    public var title: String {
        switch state {
        case .open, .locked: "Finish at your computer"
        case .noAnswer: "No answer"
        case .done:
            switch step {
            case .unlock: "Unlock is ready"
            case .neverSleep: "Never sleep is on"
            case .backup: "Backup is on"
            case .screen: "Your screen is here"
            }
        case .unknown, .ask:
            switch step {
            case .unlock: isKeyWaiting ? "Finish at your computer" : "Unlock with Face ID"
            case .neverSleep: "Finish Never sleep"
            case .backup: isRepair ? "Fix backup" : "Set up backup"
            case .screen: "See your computer here"
            }
        }
    }

    public var lead: String {
        switch state {
        case .unknown: "Life couldn’t read this from your computer."
        case .open: "Look for this Life window. Another window may cover it."
        case .locked: "It’s locked now. Life’s window is waiting behind the lock."
        case .noAnswer: "Your computer may be asleep or offline. Wake it there, then open the window again."
        case .done:
            switch step {
            case .unlock: "Life never sees your computer’s password."
            case .neverSleep: "Life stays awake, even with the lid closed."
            // Life counts it as set before he says he saved the key it shows there.
            case .backup: "An encrypted copy is made every night. Save the recovery key your computer shows."
            case .screen: "Tap the picture to click and type from your phone."
            }
        case .ask:
            switch step {
            case .unlock:
                isKeyWaiting
                    ? "It has this iPhone’s key and needs its password once."
                    : "Open your locked computer from this iPhone."
            case .neverSleep: "Your computer needs its password once. Until then it can still sleep."
            case .backup:
                isRepair
                    ? "Nothing new is being copied. Life’s window says which folder to check."
                    : "If your computer breaks, your memory is still safe."
            case .screen: "Its screen on this page, to look at and to use."
            }
        }
    }

    public var lines: [FinishLine] {
        let press = isRepair ? "Check the folder it names" : pressed
        let last = isRepair ? nil : atTheEnd
        switch state {
        case .unknown, .done: return []
        case .open, .locked:
            let note =
                state == .locked
                ? "Unlock your computer there first. This page updates by itself" : "This page updates by itself"
            return Self.lines(FinishLine(first(isDone: true), .done), FinishLine(press, .now, note: note), last)
        case .ask, .noAnswer:
            // Out of reach, nothing is his to do here yet.
            let now = state == .ask ? FinishLine.Mark.now : .next
            return hasAsked
                ? Self.lines(FinishLine(first(isDone: true), .done), FinishLine(press, now), last)
                : Self.lines(FinishLine(first(isDone: false), now), FinishLine(press, .next), last)
        }
    }

    /// Nil: there is nothing to tap.
    public func button(isOpening: Bool) -> String? {
        switch state {
        case .unknown: nil
        case .done: "Done"
        case .open, .locked, .noAnswer: isOpening ? "Opening it there" : "Open the window again"
        case .ask:
            switch step {
            case .unlock where !hasAsked: isOpening ? "Getting ready" : "Turn on"
            case .screen: isOpening ? "Opening it there" : "Turn on"
            case .unlock, .neverSleep, .backup: isOpening ? "Opening it there" : "Open it on my computer"
            }
        }
    }

    private static func lines(_ first: FinishLine, _ press: FinishLine, _ last: String?) -> [FinishLine] {
        [first, press] + (last.map { [FinishLine($0, .next)] } ?? [])
    }

    private func first(isDone: Bool) -> String {
        switch step {
        case .unlock: isDone ? "This iPhone made its key" : "This iPhone makes its key"
        case .neverSleep, .backup: isDone ? "This iPhone asked your computer" : "This iPhone asks your computer"
        case .screen: isDone ? "Turned on from this iPhone" : "This iPhone turns it on"
        }
    }

    private var pressed: String { step == .backup ? "Choose where the copy goes" : "Press the button in this window" }

    private var atTheEnd: String {
        switch step {
        case .unlock: "Check the code, enter your password"
        case .neverSleep: "Enter your computer’s password"
        case .backup: "Save the recovery key it shows"
        case .screen: "Allow Life when your computer asks"
        }
    }
}
