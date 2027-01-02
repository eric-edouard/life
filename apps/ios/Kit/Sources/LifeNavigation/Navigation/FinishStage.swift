import LifeWire

/// What only his computer can finish, as the step it opens there (`MacStep.id`).
public enum FinishStep: String, Hashable, Sendable, CaseIterable {
    case neverSleep = "power"
    case backup
    case screen = "computer_screen"

    /// The switch it stands behind.
    var setting: String {
        switch self {
        case .neverSleep: "host.neverSleep"
        case .backup: "backup"
        case .screen: SettingsMap.screenOnPhone
        }
    }
}

/// One line of a setup's steps: what happens, and how far it is.
public struct FinishLine: Hashable, Sendable {
    public enum Mark: Hashable, Sendable {
        case done, now, next
        /// It stopped here.
        case stopped
    }

    public let words: String
    public let mark: Mark
    public var note: String?

    public init(_ words: String, _ mark: Mark, note: String? = nil) {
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
        /// He chose to leave it off, there or here: nothing is left to finish.
        case leftOff

        /// Something can still change there by itself, so it is read again.
        public var isWaiting: Bool { [.open, .locked, .noAnswer].contains(self) }
    }

    public let step: FinishStep
    public let state: State
    /// This iPhone did its own part: the window was asked for.
    public let hasAsked: Bool
    /// A backup already set that stopped: another window opens for it.
    public let isRepair: Bool
    /// What is wrong with it and what to do there, in Life's words.
    public let reason: String?
    /// The last fix didn't hold (`SettingsRepairs`): said before anything else, while it is his to do.
    public let didNotHold: Bool
    /// The computer it waits at: which window to look for.
    public let system: ComputerSystem
    /// What the screen's window there is about.
    public let use: ScreenUse

    public init(
        _ step: FinishStep, state: State, hasAsked: Bool = false, isRepair: Bool = false, reason: String? = nil,
        didNotHold: Bool = false, system: ComputerSystem = .unknown, use: ScreenUse = .phone
    ) {
        (self.step, self.state, self.hasAsked, self.isRepair) = (step, state, hasAsked, isRepair)
        (self.reason, self.didNotHold, self.system, self.use) = (reason, didNotHold, system, use)
    }

    /// Where `step` stands from what Life read, and whether this iPhone just asked for its window (pure).
    public init(
        _ step: FinishStep, view: SettingsView?, isOutOfReach: Bool, hasJustAsked: Bool = false,
        didNotHold: Bool = false,
        system: ComputerSystem = .unknown
    ) {
        let status = view?.macStep(step.rawValue)?.status
        let isOn = view?.setting(step.setting).flatMap { $0.isUnavailable ? nil : $0.value.isOn }
        let isStopped = view?.isStopped(step.rawValue) == true
        let isRepair = step == .backup && isOn == true
        // Standard power is already set. The optional lid choice still opens on the Mac.
        let offersLid = step == .neverSleep && view?.hostPower?.offersClosedLid == true
        let isDone = status == .done && isOn == true && !isStopped && !offersLid
        let isOpen = status == .waiting
        let isLocked = view?.hostUnlock.map { $0.isLocked != false } == true
        let state: State =
            if isDone {
                .done
            } else if isOn == false, step == .neverSleep || step == .screen && status == .done {
                // Its window asks whether to stay awake at all, and "Sleep as usual" is an answer. The
                // screen's step can be settled with the phone's own switch off: other switches need it too.
                .leftOff
            } else if isOutOfReach {
                .noAnswer
            } else if isOpen {
                isLocked ? .locked : .open
            } else {
                status == nil || status == .unknown ? .unknown : .ask
            }
        self.init(
            step, state: state, hasAsked: isOpen || hasJustAsked, isRepair: isRepair,
            reason: isRepair ? view?.setupStep(at: step.rawValue)?.reason : nil, didNotHold: didNotHold,
            system: system, use: ScreenUse(view))
    }

    public var window: FinishWindow? { .of(step, isRepair: isRepair, use: use, on: system) }

    public var title: String {
        switch state {
        case .open: "Finish at your computer"
        case .locked: "Unlock your computer there"
        case .noAnswer: "No answer"
        case .done:
            switch step {
            case .neverSleep: "Keep awake is on"
            case .backup: "Backup is on"
            case .screen: "Your screen is here"
            }
        case .leftOff: step == .screen ? "Nothing left to do there" : "It can sleep as usual"
        case .unknown, .ask:
            switch step {
            case .neverSleep: "Computer sleep"
            case .backup: isRepair ? "Fix backup" : "Set up backup"
            case .screen:
                use == .phone
                    ? "See your computer here" : system == .windows ? "Add text reading" : "Allow Screen Recording"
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
        case .locked: "Life’s window is waiting behind the lock."
        case .noAnswer: "Your computer may be asleep or offline. Wake it there, then open the window again."
        case .done:
            switch step {
            case .neverSleep: "Check Computer sleep for your current settings."
            // Life counts it as set before he says he saved the key it shows there.
            case .backup: "An encrypted copy is made every night. Save the recovery key your computer shows."
            case .screen: "Tap the picture to click and type from your phone."
            }
        case .leftOff:
            step == .screen ? "Life needs nothing more from your computer." : "Life pauses while it sleeps."
        case .ask:
            didNotHold ? SettingsAlert.didNotHold + asks : asks
        }
    }

    /// Why he is asked, before its window opens.
    private var asks: String {
        switch step {
        case .neverSleep: "Choose when your computer should stay awake."
        case .backup:
            isRepair
                ? reason ?? "Nothing new is copied. A full or unplugged drive stops it."
                : "If your computer breaks, your memory is still safe."
        case .screen:
            use == .phone
                ? "Its screen on this page, to look at and to use."
                : system == .windows
                    ? "Windows can’t read text in your language yet."
                    : "Life sees nothing of its screen until you allow it there."
        }
    }

    public var lines: [FinishLine] {
        guard ![.unknown, .done, .leftOff].contains(state) else { return [] }
        let isFirstDone = hasAsked || [.open, .locked].contains(state)
        // What is his to do now: nothing on the phone while the computer is locked or doesn't answer.
        let now: Int? =
            switch state {
            case .open: 1
            case .ask: isFirstDone ? 1 : 0
            case .unknown, .locked, .noAnswer, .done, .leftOff: nil
            }
        let mark: (Int) -> FinishLine.Mark = { line in
            line == now ? .now : line < now ?? (isFirstDone ? 1 : 0) ? .done : .next
        }
        let press = state == .open ? "This page updates by itself" : state == .locked ? "After you unlock it" : nil
        let lines = [
            FinishLine(isFirstDone ? "This iPhone asked your computer" : "This iPhone asks your computer", mark(0)),
            FinishLine(
                isRepair ? reason == nil ? "Check the drive or folder it copies to" : "Fix it there" : pressed, mark(1),
                note: press),
        ]
        return isRepair ? lines : lines + [FinishLine(atTheEnd, mark(2))]
    }

    /// Nil: there is nothing to tap.
    public func button(isOpening: Bool) -> String? {
        switch state {
        case .unknown: nil
        case .done, .leftOff: "Done"
        case .open, .locked, .noAnswer: isOpening ? "Opening it there" : "Open the window again"
        case .ask:
            isOpening ? "Opening it there" : hasAsked ? "Open the window again" : "Open it on my computer"
        }
    }

    /// The next thing to do is at the computer: the button here only asks again.
    public var isTheirs: Bool { [.open, .locked].contains(state) || state == .ask && hasAsked }

    private var pressed: String { step == .backup ? "Choose where the copy goes" : "Press the button in this window" }

    private var atTheEnd: String {
        switch step {
        case .neverSleep: "Approve on your computer if asked"
        case .backup: "Save the recovery key it shows"
        case .screen:
            system == .windows && use == .find
                ? "Windows adds it, which can take a minute" : "Allow Life when your computer asks"
        }
    }
}
