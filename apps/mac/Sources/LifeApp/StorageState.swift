import Observation

/// Whether Life's folder is open, for the menu bar. A file of its own: MacRecovery's `Observation` hides Apple's module.
@MainActor @Observable internal final class StorageState {
    internal static let shared: StorageState = .init()

    /// Whether anything of Life may be shown or started.
    internal var isOpen: Bool = true
    /// Whether its files are being moved to an encrypted volume.
    internal var isConverting: Bool = false
}
