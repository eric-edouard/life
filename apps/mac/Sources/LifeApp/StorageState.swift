import Observation

/// Whether Life's folder is open, for the menu bar. A file of its own: MacRecovery's `Observation` hides Apple's module.
@MainActor @Observable internal final class StorageState {
    internal static let shared: StorageState = .init()

    /// Whether anything of Life may be shown or started: only once this is the one Life, and its folder is open.
    internal var isOpen: Bool = false
    /// Whether its files are being moved to an encrypted volume.
    internal var isPreparing = false
    internal var isConverting: Bool = false
}
