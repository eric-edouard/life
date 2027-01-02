import Foundation
import LifeWire

/// The one button under an ask that failed for its AI account (Android's `FailedAskAccountStep`): always one that works.
public enum FailedAskAccountStep: Sendable, Equatable {
    /// Life refused it for a sign-in, and the computer says no account is in: this phone signs in.
    case signInHere
    /// Anything else, an older ask whose account is in since included: the way to the computer stays.
    case atComputer
    /// Its account was missing while this ask stood here, and is in now: the same ask again.
    case askAgain
    /// The same for what the pendant heard, which is his to read first.
    case edit

    /// What he can do now. Nil: Life's own words, which name the way at the computer.
    public var words: String? {
        switch self {
        case .signInHere: "No AI account is signed in. Sign in, then ask again."
        case .atComputer: nil
        case .askAgain, .edit: "Your AI account is signed in now. You can ask again."
        }
    }

    /// `wasMissing`: an earlier read, since this ask failed, said so. Done alone proves no repair: another account may
    /// be in.
    public init(_ ask: ThreadEntry, status: MacStep.Status?, wasMissing: Bool, isLatest: Bool) {
        let canGoAgain =
            ask.phase == .failed && ask.follows == nil && !ask.isInterrupted && !ask.isBlocked
            && !ask.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        self =
            switch status {
            case _ where ask.failureAction != .signInOnComputer: .atComputer
            case .needed: .signInHere
            case .done where wasMissing && isLatest && canGoAgain:
                ask.spoken == nil && ask.pressId == nil ? .askAgain : .edit
            case .done, .broken, .waiting, .unknown, nil: .atComputer
            }
    }
}
