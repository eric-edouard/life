import LifeNavigation
import LifeWire

/// The sign-in at the computer for the account a refused mail goes from, opened from its draft. The computer's Google step
/// speaks for all accounts together and may be an old read: only a change seen since this page opened the window is a sign-in.
public struct DraftSignIn: Hashable, Sendable {
    public let address: String
    private var hasOpened = false
    /// The step needed him when a window opened and has not read done at a later opening, so reading it done is news.
    private var canConfirm = false

    public init(address: String) { self.address = address }

    /// The window opened there. `view`: read just before, nil when that read failed.
    public mutating func opened(after view: SettingsView?) {
        hasOpened = true
        let before = Self.status(view)
        // Opened again over a done read: that read is no news of this account any more.
        canConfirm = [.needed, .broken].contains(before) || (canConfirm && before != .done)
    }

    private static func status(_ view: SettingsView?) -> MacStep.Status? {
        let status = view?.macStep("google")?.status
        return status == .done && view?.isStopped("google") == true ? .broken : status
    }

    /// Where it stands (pure). It never says this account is signed in: only his next Send can tell.
    public func stage(_ view: SettingsView?, isOutOfReach: Bool) -> ComputerStepStage {
        let status = Self.status(view)
        let isLocked = view?.hostUnlock.map { $0.isLocked != false } == true
        let isThere = status == .waiting || (hasOpened && ![.needed, .broken].contains(status))
        let state: FinishStage.State =
            if status == .done, canConfirm {
                .done
            } else if isOutOfReach {
                .noAnswer
            } else if isThere {
                isLocked ? .locked : .open
            } else {
                .ask
            }
        let title =
            switch state {
            case .done: "Google works again"
            case .noAnswer: "No answer"
            case .locked: "Unlock your computer there"
            case .open: "Finish at your computer"
            case .ask, .unknown, .leftOff: address
            }
        let lead =
            switch state {
            case .done: "Your draft goes from \(address). Nothing was sent: tap Try again on it."
            case .noAnswer: "Your computer may be asleep or offline. Wake it there, then try again."
            case .locked: "It is waiting behind the lock."
            case .open: "It is open there. Another window may cover it."
            case .ask, .unknown, .leftOff:
                switch status {
                case .done: "Google shows as signed in there, but it refused this mail."
                case .needed, .broken: "Google needs you to sign in there."
                case .waiting, .unknown, nil: "Life couldn’t check Google on your computer."
                }
            }
        let note: String? =
            switch state {
            case .locked: "After you unlock it"
            case .open where canConfirm: "This page updates by itself"
            case .open where status == .done: "Google shows as signed in there, but Life can’t confirm this account"
            case .open: "Life can’t tell from here when it’s done"
            default: nil
            }
        let isAsked = hasOpened || isThere
        return ComputerStepStage(
            state: state, title: title, lead: lead,
            lines: state == .done
                ? []
                : [
                    FinishLine(
                        isAsked ? "This iPhone asked your computer" : "This iPhone asks your computer",
                        isAsked ? .done : state == .ask ? .now : .next),
                    FinishLine("Sign in to \(address)", state == .open ? .now : .next, note: note),
                    FinishLine("Tap Try again on your draft", .next),
                ],
            back: "Back to the draft")
    }
}
