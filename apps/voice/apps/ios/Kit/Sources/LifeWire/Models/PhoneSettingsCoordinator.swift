import Foundation

/// Pure coordination for the phone's own settings (`PhoneSettings` in the app): first-move uploads, serialized
/// `noPendant` uploads with latest-intent coalescing, and carrying out the latest settings read only once every upload
/// finishes (#2922). Holds no `UserDefaults` or `LifeStore` references so every interleaving is unit-tested in Kit.
public struct PhoneSettingsCoordinator: Sendable, Equatable {
    /// What to carry out on the phone once no upload is in flight.
    public struct CarryOut: Equatable, Sendable {
        public let phone: PhoneSettingValues
        /// True when a local `noPendant` pick has not yet been taken by Life and should be uploaded instead of
        /// overwriting local state from `phone.hasNoPendant`.
        public let shouldSendNoPendant: Bool

        public init(phone: PhoneSettingValues, shouldSendNoPendant: Bool) {
            self.phone = phone
            self.shouldSendNoPendant = shouldSendNoPendant
        }
    }

    /// Next step returned by a coordinator transition.
    public enum Action: Equatable, Sendable {
        case none
        case uploadFirstMove(Set<String>)
        case uploadNoPendant(Bool)
        case carryOut(CarryOut)
    }

    public private(set) var movedKeys: Set<String>
    public private(set) var noPendantUnsent: Bool
    private var desiredNoPendant: Bool?
    private var isUploadingFirstMove = false
    private var isUploadingNoPendant = false
    private var latestRead: PhoneSettingValues?
    private var needsCarryOut = false

    public var isUploading: Bool { isUploadingFirstMove || isUploadingNoPendant }

    public init(movedKeys: Set<String>, noPendantUnsent: Bool) {
        self.movedKeys = movedKeys
        self.noPendantUnsent = noPendantUnsent
    }

    /// A `read_settings` result arrived: starts first-move if keys are unmoved, defers carry-out while any upload is
    /// in flight, or carries out immediately.
    public mutating func onRead(holdsPhoneSettings: Bool, phone: PhoneSettingValues) -> Action {
        guard holdsPhoneSettings else { return .none }
        latestRead = phone
        if isUploading {
            needsCarryOut = true
            return .none
        }
        return nextReadAction(for: phone)
    }

    /// His tap on "no pendant" (or "I have one after all"): starts an upload now if none is in flight, otherwise
    /// coalesces the latest desired value to send once the in-flight upload finishes (preventing out-of-order writes).
    public mutating func beginNoPendant(_ hasNone: Bool) -> Bool? {
        noPendantUnsent = true
        if isUploadingNoPendant {
            desiredNoPendant = hasNone
            return nil
        }
        isUploadingNoPendant = true
        desiredNoPendant = nil
        return hasNone
    }

    /// First-move upload completed (`accepted`: true when succeeded or refused while reachable; false when out of reach).
    public mutating func finishFirstMove(accepted: Bool) -> Action {
        isUploadingFirstMove = false
        if accepted { movedKeys = Set(PhoneSettingValues.keys) }
        return deferredCarryOut(accepted: accepted)
    }

    /// In-flight `noPendant` upload completed (`accepted`: true when succeeded or refused while reachable; false when
    /// out of reach). Runs the latest coalesced intent next when reachable, else clears `noPendantUnsent` and flushes
    /// any deferred carry-out once all uploads finish.
    public mutating func finishNoPendant(accepted: Bool) -> Action {
        if accepted, let next = desiredNoPendant {
            desiredNoPendant = nil
            return .uploadNoPendant(next)
        }
        desiredNoPendant = nil
        isUploadingNoPendant = false
        if accepted { noPendantUnsent = false }
        return deferredCarryOut(accepted: accepted)
    }

    private mutating func deferredCarryOut(accepted: Bool) -> Action {
        guard !isUploading, accepted, needsCarryOut, let phone = latestRead else { return .none }
        return nextReadAction(for: phone)
    }

    private mutating func nextReadAction(for phone: PhoneSettingValues) -> Action {
        let unmoved = Set(PhoneSettingValues.keys).subtracting(movedKeys)
        if !unmoved.isEmpty {
            isUploadingFirstMove = true
            needsCarryOut = true
            return .uploadFirstMove(unmoved)
        }
        needsCarryOut = false
        return .carryOut(.init(phone: phone, shouldSendNoPendant: noPendantUnsent))
    }
}
