import LifeWire

/// How his unlock from this iPhone ended: his computer unlocked, it was open already, he cancelled Face ID (nothing to
/// say), or it failed with why (`LifeStore.unlockHostOutcome`). A card's Unlock answers only on `unlocked`: nothing
/// checked that it is him on `alreadyOpen`.
public enum HostUnlockOutcome: Sendable, Equatable {
    case unlocked
    case alreadyOpen
    case cancelled
    case failed(String, missing: DeviceProtection? = nil)
}
