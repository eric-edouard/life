/// What an ask that failed for its AI account offers now (Android's `FailedAskAccountStep`).
public enum FailedAskAccountStep: Sendable, Equatable {
    /// The computer says no account is in: this phone signs in.
    case signInHere
    /// Unread, waiting there, or another account is in: only the computer can tell more.
    case atComputer
    /// It was missing while this ask stood here, and is in now.
    case repaired

    /// `wasMissing`: an earlier read, since this ask failed, said so. Done alone proves no repair: another account may
    /// be in.
    public init(_ status: MacStep.Status?, wasMissing: Bool) {
        self =
            switch status {
            case .needed, .broken: .signInHere
            case .done where wasMissing: .repaired
            case .done, .waiting, .unknown, nil: .atComputer
            }
    }
}
