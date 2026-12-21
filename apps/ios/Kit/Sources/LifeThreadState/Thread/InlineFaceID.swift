import Foundation

/// A Face ID check his live Ask Life answer confirms in place (the `face_id` line, `request_owner_face_id`): Life's
/// card `ref` and `cardVersion`, answered only from this answer while it is on screen. The device-owner check runs at
/// once (no tap); passed, it reads Verified; cancelled or failed, Not confirmed with one Try again.
public struct InlineFaceID: Equatable, Sendable {
    public enum Phase: Equatable, Sendable { case confirming, verified, notConfirmed }

    /// The fixed card's confirming option (`faceIdRequestOf`, `face-id-check.ts`).
    public static let option = "confirm"

    public let ref: String
    public let cardVersion: String
    public private(set) var phase: Phase = .confirming
    /// A device-owner check or its answer is under way: never a second at once.
    public private(set) var isPrompting = false

    public init(ref: String, cardVersion: String) { (self.ref, self.cardVersion) = (ref, cardVersion) }

    /// Whether to run the check now: only while confirming and none runs.
    public mutating func begin() -> Bool {
        guard phase == .confirming, !isPrompting else { return false }
        isPrompting = true
        return true
    }

    /// The check and its answer ended: Life took his verified answer, or not.
    public mutating func ended(isVerified: Bool) {
        guard isPrompting else { return }
        (isPrompting, phase) = (false, isVerified ? .verified : .notConfirmed)
    }

    /// His Try again after Not confirmed: confirming again, so the check runs once more.
    public mutating func retry() {
        if phase == .notConfirmed { phase = .confirming }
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
