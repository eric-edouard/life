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
    /// Unlock's, the one its password prompt will show.
    public let code: String?

    public init(
        _ step: FinishStep, state: State, hasAsked: Bool = false, isRepair: Bool = false, code: String? = nil
    ) {
        (self.step, self.state, self.hasAsked, self.isRepair) = (step, state, hasAsked, isRepair)
        self.code = code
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
            hasAsked: isOpen || step == .unlock && hasKey, isRepair: step == .backup && isOn,
            code: step == .unlock ? unlock.waitingCode : nil)
    }

    public var window: FinishWindow { .of(step, isRepair: isRepair) }

    /// The key went, but its window isn't open.
    private var isKeyWaiting: Bool { step == .unlock && hasAsked }

    public var title: String {
        switch state {
        case .open: "Finish at your computer"
        case .locked: "Unlock your computer there"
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
        case .locked: "Life’s window is waiting behind the lock."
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
        guard state != .unknown, state != .done else { return [] }
        // What is his to do now: nothing on the phone while the computer is locked or doesn't answer.
        let now = state == .open || state == .ask && hasAsked ? 1 : state == .ask ? 0 : nil
        let isFirstDone = hasAsked || state == .open || state == .locked
        let press = state == .open ? "This page updates by itself" : state == .locked ? "After you unlock it" : nil
        let lines = [
            FinishLine(first(isDone: isFirstDone), isFirstDone ? .done : now == 0 ? .now : .next),
            FinishLine(isRepair ? "Check the folder it names" : pressed, now == 1 ? .now : .next, note: press),
        ]
        return isRepair
            ? lines : lines + [FinishLine(atTheEnd, .next, note: code.map { "The code will be \($0)" })]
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
