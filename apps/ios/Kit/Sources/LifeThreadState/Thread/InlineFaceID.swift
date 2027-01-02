import Foundation
import LifeNavigation

/// A Face ID check his live Ask Life answer confirms in place (the `face_id` line, `request_owner_face_id`): Life's
/// card `ref` and `cardVersion`, answered only from this answer while it is on screen. The device-owner check runs on a
/// tap; passed, it reads Verified; cancelled or failed, Not confirmed with one Try again.
public struct InlineFaceID: Equatable, Sendable {
    public enum Phase: Equatable, Sendable { case waiting, confirming, verified, notConfirmed }

    /// The fixed card's confirming option (`faceIdRequestOf`, `face-id-check.ts`).
    public static let option = "confirm"

    public let ref: String
    public let cardVersion: String
    public private(set) var phase: Phase = .waiting
    /// Why the last check did not pass, until the next or until it no longer holds.
    public private(set) var refusal: OwnerCheckRefusal?
    /// The last refusal he could act on: once it is no longer said, its line keeps its room so nothing moves.
    public private(set) var heldRefusal: OwnerCheckRefusal?
    /// A device-owner check or its answer is under way: never a second at once.
    public var isPrompting: Bool { phase == .confirming }

    public init(ref: String, cardVersion: String) { (self.ref, self.cardVersion) = (ref, cardVersion) }

    /// Only a tap starts a check, including a retry.
    public mutating func begin() -> Bool {
        guard phase == .waiting || phase == .notConfirmed else { return false }
        (phase, refusal) = (.confirming, nil)
        return true
    }

    /// The check and its answer ended: Life took his verified answer, or not.
    public mutating func ended(isVerified: Bool, refusal: OwnerCheckRefusal? = nil) {
        guard isPrompting else { return }
        self.refusal = refusal
        if let refusal, refusal.hasRemedy { heldRefusal = refusal }
        phase = isVerified ? .verified : .notConfirmed
    }

    /// This device has a passcode now: only the line goes. Nothing is checked until he taps Try again.
    public mutating func passcodeWasSet() {
        if refusal == .noPasscode { refusal = nil }
    }

    /// How this device confirms it is its owner: the row's glyph follows it; the words never name it.
    public enum Method: Equatable, Sendable {
        case faceID, touchID, opticID, passcode

        /// SF Symbol of the method; a lock for the passcode alone.
        public var symbol: String {
            switch self {
            case .faceID: "faceid"
            case .touchID: "touchid"
            case .opticID: "opticid"
            case .passcode: "lock.fill"
            }
        }
    }
}
