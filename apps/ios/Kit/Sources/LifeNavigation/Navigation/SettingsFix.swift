import LifeWire

/// The way out of one thing that needs him: never a general page, never a dead end.
public struct SettingsFix: Hashable, Sendable {
    public enum Landing: Hashable, Sendable {
        /// Asked again right there.
        case tryAgain
        /// The pendant's recordings, fetched right there.
        case syncPendant
        /// The page where that very thing is solved.
        case page(SettingsPath)
        /// One computer step's own sheet, which says what to do when the computer is locked or doesn't answer.
        case computerStep(String)
    }

    public let button: String
    public let landing: Landing
    /// Said when it is still not solved after it, or its place can't open: who can solve it, and how.
    public let ifStuck: String

    init(_ button: String, _ landing: Landing, ifStuck: String) {
        (self.button, self.landing, self.ifStuck) = (button, landing, ifStuck)
    }
}

extension SettingsAlert {
    /// The one table: what its button says, where that lands, and what then if it doesn't help.
    public var fix: SettingsFix {
        switch self {
        case .offline:
            SettingsFix(
                "Try again", .tryAgain, ifStuck: "Still no internet. Check Wi-Fi or mobile data on this iPhone.")
        case .outOfReach:
            SettingsFix("Try again", .tryAgain, ifStuck: "Still no answer. Wake your computer where it is.")
        case .memoryAIStopped(.usedUp):
            SettingsFix(
                "Use another AI", .page(.ai(.memory)), ifStuck: "Still used up. Choose another AI, or wait until then.")
        case .memoryAIStopped(.signedOut):
            SettingsFix(
                "Sign in again", .computerStep("ai"), ifStuck: "Still signed out. Finish the sign-in at your computer.")
        case .memoryAIStopped(.other):
            SettingsFix(
                "Fix Memory AI", .page(.ai(.memory)),
                ifStuck: "Still stopped. Choose another AI, or sign in at your computer.")
        case .accessGone:
            SettingsFix(
                "Allow it again", .computerStep(Self.fullDiskAccess),
                ifStuck: "Still not allowed. Turn on Life under Full Disk Access at your computer.")
        case .backupStopped:
            SettingsFix(
                "Fix backup", .computerStep(FinishStep.backup.rawValue),
                ifStuck: "Still not copying. Life’s window on your computer says which folder to check.")
        case .signedOut(let source, let name):
            SettingsFix(
                "Sign in", .page(.reconnectNetwork(source: source, label: name)),
                ifStuck: "Still signed out. Check \(name) on your phone, then sign in again.")
        case .pendantFull:
            SettingsFix(
                "Empty it now", .syncPendant,
                ifStuck: "Still full. Keep the pendant next to this iPhone, with Life open.")
        case .stepStopped(let id, _, _):
            SettingsFix("Fix it", .computerStep(id), ifStuck: "Still not working. Finish it at your computer.")
        }
    }
}
