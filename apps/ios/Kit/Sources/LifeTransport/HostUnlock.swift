import LifeWire

/// How his unlock from this iPhone ended: his computer unlocked, he cancelled Face ID (nothing to say), or it failed
/// with why (`LifeStore.unlockHostOutcome`). A card's Unlock answers only on `unlocked`.
public enum HostUnlockOutcome: Sendable, Equatable {
    case unlocked
    case cancelled
    case failed(String, missing: DeviceProtection? = nil)
}
