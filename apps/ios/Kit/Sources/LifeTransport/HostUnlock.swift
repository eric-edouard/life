import LifeWire

/// How his unlock from this iPhone ended: his computer unlocked, it was open already, he cancelled Face ID (nothing to
/// say), or it failed with why (`LifeStore.unlockHostOutcome`). On `alreadyOpen` the computer already withdrew open
/// unlock cards on `not-locked`, so a card's Unlock settles locally without forging `ownerVerified`.
public enum HostUnlockOutcome: Sendable, Equatable {
    case unlocked
    case alreadyOpen
    case cancelled
    case failed(String, missing: DeviceProtection? = nil)
}
