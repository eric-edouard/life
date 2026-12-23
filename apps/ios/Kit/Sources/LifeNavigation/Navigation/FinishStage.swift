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
        /// Its button was pressed: macOS asks for the password, showing Unlock's number. Only the computer can say so.
        case check
        /// The window waits behind the lock.
        case locked
        case noAnswer
        case done
        /// He chose to leave it off, there or here: nothing is left to finish.
        case leftOff

        /// Something can still change there by itself, so it is read again.
        public var isWaiting: Bool { [.open, .check, .locked, .noAnswer].contains(self) }
    }

    public let step: FinishStep
    public let state: State
    /// This iPhone did its own part: the key is there, or the window was asked for.
    public let hasAsked: Bool
    /// A backup already set that stopped: another window opens for it.
    public let isRepair: Bool
    /// What is wrong with it and what to do there, in Life's words.
    public let reason: String?
    /// Unlock's, the one its password prompt will show.
    public let code: String?
    /// The computer it waits at: which window to look for.
    public let system: ComputerSystem

    public init(
        _ step: FinishStep, state: State, hasAsked: Bool = false, isRepair: Bool = false, reason: String? = nil,
        code: String? = nil, system: ComputerSystem = .unknown
    ) {
        (self.step, self.state, self.hasAsked, self.isRepair) = (step, state, hasAsked, isRepair)
        (self.reason, self.code, self.system) = (reason, code, system)
    }

    /// Where `step` stands from what Life read (pure).
    public init(
        _ step: FinishStep, view: SettingsView?, unlock: UnlockState, isOutOfReach: Bool,
        system: ComputerSystem = .unknown
    ) {
        let status = view?.macStep(step.rawValue)?.status
        let isOn = view?.setting(step.setting).flatMap { $0.isUnavailable ? nil : $0.value.isOn }
        let isStopped = view?.isStopped(step.rawValue) == true
        let isRepair = step == .backup && isOn == true
        // Never sleep's step is granted for good and a paused backup is set: neither says it is on.
        let isDone = step == .unlock ? unlock == .ready : status == .done && isOn == true && !isStopped
        let isOpen = status == .waiting
        var hasKey = false
        if case .approveOnComputer = unlock { hasKey = true }
        let code = step == .unlock ? unlock.waitingCode : nil
        let isLocked = view?.hostUnlock?.isLocked == true
        let state: State =
            if isDone {
                .done
            } else if step == .neverSleep, isOn == false {
                // Its window asks whether to stay awake at all, and "Sleep as usual" is an answer.
                .leftOff
            } else if isOutOfReach {
                .noAnswer
            } else if !isLocked, code != nil, view?.hostUnlock?.isAskingPassword == true {
                .check
            } else if isOpen {
                isLocked ? .locked : .open
            } else {
                status == nil || status == .unknown ? .unknown : .ask
            }
        self.init(
            step, state: state, hasAsked: isOpen || step == .unlock && hasKey,
            isRepair: isRepair, reason: isRepair ? view?.setupStep(at: step.rawValue)?.reason : nil, code: code,
            system: system)
    }

    /// The number to compare, only while the password prompt shows it too. Never called a code on screen: he looked for
    /// where to type it (the owner, 23 Dec 2026).
    public var numberToCompare: String? { state == .check ? code : nil }

    public var window: FinishWindow? { .of(step, isRepair: isRepair, on: system) }

    /// The key went, but its window isn't open.
    private var isKeyWaiting: Bool { step == .unlock && hasAsked }

    public var title: String {
        switch state {
        case .open: "Finish at your computer"
        case .check: "Same number on both?"
        case .locked: "Unlock your computer there"
        case .noAnswer: "No answer"
        case .done:
            switch step {
            case .unlock: "Unlock is ready"
            case .neverSleep: "Never sleep is on"
            case .backup: "Backup is on"
            case .screen: "Your screen is here"
            }
        case .leftOff: "It can sleep as usual"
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
        // Its window can't name a full disk.
        case .open where reason != nil: reason ?? ""
        case .open:
            system == .windows
                ? "Look for this Life page in your browser there. Another window may cover it."
                : "Look for this Life window. Another window may cover it."
        case .check: "Nothing to type but your computer’s password. If the numbers differ, cancel there."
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
        case .leftOff: "Life pauses while it sleeps."
        case .ask:
            switch step {
            case .unlock:
                isKeyWaiting
                    ? "It has this iPhone’s key and needs its password once."
                    : "Open your locked computer from this iPhone."
            case .neverSleep: "Your computer needs its password once. Until then it can still sleep."
            case .backup:
                isRepair
                    ? reason ?? "Nothing new is being copied. Life’s window says which folder to check."
                    : "If your computer breaks, your memory is still safe."
            case .screen: "Its screen on this page, to look at and to use."
            }
        }
    }

    public var lines: [FinishLine] {
        guard ![.unknown, .done, .leftOff].contains(state) else { return [] }
        let isFirstDone = hasAsked || [.open, .check, .locked].contains(state)
        // What is his to do now: nothing on the phone while the computer is locked or doesn't answer.
        let now: Int? =
            switch state {
            case .check: 2
            case .open: 1
            case .ask: isFirstDone ? 1 : 0
            case .unknown, .locked, .noAnswer, .done, .leftOff: nil
            }
        let mark: (Int) -> FinishLine.Mark = { line in
            line == now ? .now : line < now ?? (isFirstDone ? 1 : 0) ? .done : .next
        }
        let press = state == .open ? "This page updates by itself" : state == .locked ? "After you unlock it" : nil
        let lines = [
            FinishLine(first(isDone: isFirstDone), mark(0)),
            FinishLine(
                isRepair ? reason == nil ? "Check the folder it names" : "Fix it there" : pressed, mark(1), note: press),
        ]
        return isRepair ? lines : lines + [FinishLine(atTheEnd, mark(2))]
    }

    /// Nil: there is nothing to tap.
    public func button(isOpening: Bool) -> String? {
        switch state {
        case .unknown: nil
        case .done, .leftOff: "Done"
        case .open, .check, .locked, .noAnswer: isOpening ? "Opening it there" : "Open the window again"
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
        case .unlock: "See the same number, enter your password"
        case .neverSleep: "Enter your computer’s password"
        case .backup: "Save the recovery key it shows"
        case .screen: "Allow Life when your computer asks"
        }
    }
}
