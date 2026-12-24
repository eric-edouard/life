import LifeWire

/// What one try at unlocking his computer leaves (plan/2026-12-23-unlock-options.md, section 9): what he sees, and what
/// happens to the password this iPhone keeps.
public struct UnlockResult: Equatable, Sendable {
    public enum Shows: Equatable, Sendable {
        case unlocked
        /// Another try is still being made there.
        case stillUnlocking
        case trouble(UnlockTrouble)
        /// Something only the computer can allow or take away first.
        case allowTyping, removeOldUnlock
        /// The switch is off: nothing to say, the key says "Tap to turn on".
        case off
    }

    public let shows: Shows
    /// The kept password goes: only after a try macOS counted as failed, or with the switch read as off.
    public let forgets: Bool
    /// The field was seen empty, or the computer reads open: the red card goes.
    public let clearsLeftTyped: Bool

    init(_ shows: Shows, forgets: Bool = false, clearsLeftTyped: Bool = false) {
        (self.shows, self.forgets, self.clearsLeftTyped) = (shows, forgets, clearsLeftTyped)
    }

    /// After the sealed password went (pure). No answer at all is `unknown`: it is kept and nothing is sent again.
    public static func of(finish answer: UnlockFinishAnswer?) -> UnlockResult {
        guard let answer else { return UnlockResult(.trouble(.unsure)) }
        let isCleared = answer.cleared == true
        switch answer.outcome {
        case "unlocked": return UnlockResult(.unlocked, clearsLeftTyped: true)
        case "wrong": return UnlockResult(.trouble(.wrong), forgets: true, clearsLeftTyped: isCleared)
        case "not-cleared": return UnlockResult(.trouble(.leftTyped), forgets: answer.why == "wrong")
        case "refused": return of(refusal: answer.why, isCleared: isCleared)
        default: return UnlockResult(.trouble(.unsure), clearsLeftTyped: isCleared)
        }
    }

    /// The computer typed nothing, or said why before the password went (pure).
    public static func of(refusal why: String?, isCleared: Bool = false) -> UnlockResult {
        let shows: Shows =
            switch why {
            case "not-locked": .trouble(.alreadyOpen)
            case "other-user": .trouble(.anotherUser)
            case "field-disabled": .trouble(.mustWait)
            case "no-field": .trouble(.noField)
            case "no-accessibility", "no-post-access": .allowTyping
            case "old-install": .removeOldUnlock
            case "busy": .stillUnlocking
            case "off": .off
            default: .trouble(.unsure)
            }
        return UnlockResult(shows, forgets: shows == .off, clearsLeftTyped: isCleared || why == "not-locked")
    }

    /// Nothing reached the computer before the password would have gone.
    public static let outOfReach = UnlockResult(.trouble(.outOfReach))
}

/// What went wrong, in the approved words: it takes the place of the two round keys, with one way on.
public enum UnlockTrouble: String, CaseIterable, Sendable {
    case wrong, unsure, noField, anotherUser, mustWait, leftTyped, alreadyOpen, outOfReach, faceChanged, noFaceID

    public var title: String {
        switch self {
        case .wrong: "That password didn’t work"
        case .unsure: "No clear answer"
        case .noField: "No password field there"
        case .anotherUser: "Another user is on the screen"
        case .mustWait: "Too many wrong tries"
        case .leftTyped: "Your password may still be typed there"
        case .alreadyOpen: "Already unlocked"
        case .outOfReach: "Can’t reach your computer"
        case .faceChanged: "Face ID changed"
        case .noFaceID: "Needs Face ID"
        }
    }

    public var detail: String {
        switch self {
        case .wrong: "This iPhone forgot it, so it won’t be typed again."
        case .unsure: "Your computer may still be locked. This iPhone kept the password."
        case .noField: "Life couldn’t find where to type, so it typed nothing."
        case .anotherUser: "Switch to yours at the computer, then try again."
        case .mustWait: "Your computer makes everyone wait. Try again a little later."
        case .leftTyped: "Someone at your computer could press Return and open it. Trying again clears it first."
        case .alreadyOpen: "It was open before Life typed anything."
        case .outOfReach: "Nothing was typed."
        case .faceChanged: "So this iPhone forgot the password, to keep it safe."
        case .noFaceID: "It keeps your password behind your face. Turn it on in your iPhone’s settings."
        }
    }

    public enum Way: Sendable, Equatable { case typeAgain, tryAgain, done, seeWhatToCheck, openPhoneSettings }

    public var way: Way {
        switch self {
        case .wrong, .faceChanged: .typeAgain
        case .unsure, .noField, .anotherUser, .leftTyped: .tryAgain
        case .mustWait, .alreadyOpen: .done
        case .outOfReach: .seeWhatToCheck
        case .noFaceID: .openPhoneSettings
        }
    }

    public var button: String {
        switch way {
        case .typeAgain: "Type it again"
        case .tryAgain: "Try again"
        case .done: "Done"
        case .seeWhatToCheck: "See what to check"
        case .openPhoneSettings: "Open phone settings"
        }
    }
}
