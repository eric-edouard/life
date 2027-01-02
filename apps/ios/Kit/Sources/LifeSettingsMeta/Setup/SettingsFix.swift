import LifeNavigation
import LifeWire

/// The way out of one thing that needs him: never a general page, never a dead end.
public struct SettingsFix: Hashable, Sendable {
    /// Each of these says itself who can solve it, and how, when it can't go on.
    public enum Landing: Hashable, Sendable {
        /// The computer asked again, then what to check there.
        case reach
        /// The pendant's recordings, fetched right there.
        case syncPendant
        /// The page where that very thing is solved.
        case page(SettingsPath)
        /// One computer step's own sheet (`FinishStage`, `ComputerStepStage`).
        case computerStep(String)
        /// Pairing a pendant.
        case pairPendant
        /// Setup's questions, asked in the chat with Life.
        case interview
    }

    public let button: String
    public let landing: Landing

    init(_ button: String, _ landing: Landing) { (self.button, self.landing) = (button, landing) }
}

extension ListedSetupStep {
    /// Where a step of setup is done, by its id: at the computer when it has a step there, else its own page here. Nil
    /// for a step this app doesn't know.
    static func landing(of id: String, macStep: String?) -> SettingsFix.Landing? {
        if let macStep { return .computerStep(macStep) }
        return switch id {
        case "full_disk_access": .computerStep(MacStep.fullDiskAccessID)
        case "ai", "power", "reach", "backup", "agents", "google", "transcription", "computer_screen":
            .computerStep(id)
        case "how_far_back": .page(.value("backfillFrom"))
        case "health", "notifications", "location": .page(.phone(.permissions))
        case "pendant": .pairPendant
        case "owner_voice": .page(.ownerVoice)
        case "messaging": .page(.messagingNetworks)
        case "interview": .interview
        default: nil
        }
    }
}

extension SettingsAlert {
    /// The one table: what its button says, and where that lands.
    public var fix: SettingsFix {
        switch self {
        // Its card tries again itself; a row of it opens the computer's page.
        case .leftTyped: SettingsFix("Try again", .page(.area(.computer)))
        case .offline, .outOfReach: SettingsFix("Try again", .reach)
        case .unknownPhone: SettingsFix("Open Connection", .page(.phone(.connection)))
        case .memoryAIStopped(.usedUp): SettingsFix("Use another AI", .page(.ai(.memory)))
        case .memoryAIStopped(.signedOut): SettingsFix("Sign in again", .computerStep("ai"))
        case .memoryAIStopped(.other): SettingsFix("Fix Memory AI", .page(.ai(.memory)))
        case .accessGone: SettingsFix("Allow it again", .computerStep(MacStep.fullDiskAccessID))
        case .backupStopped: SettingsFix("Fix backup", .computerStep(FinishStep.backup.rawValue))
        case .signedOut(let source, let name, let fromPhone):
            fromPhone
                ? SettingsFix("Sign in", .page(.reconnectNetwork(source: source, label: name)))
                : SettingsFix("Open", .page(.messagingNetworks))
        case .pendantFull: SettingsFix("Sync now", .syncPendant)
        case .stepStopped(let id, _, _):
            SettingsFix("Fix it", ListedSetupStep.landing(of: id, macStep: nil) ?? .computerStep(id))
        }
    }

    /// Its window waits on the computer now, where he left it; behind the lock or not. Nil: none does.
    public func windowWaiting(in view: SettingsView?) -> FinishStage.State? {
        guard case .computerStep(let id) = fix.landing, view?.macStep(id)?.status == .waiting else { return nil }
        return view?.hostUnlock.map { $0.isLocked != false } == true ? .locked : .open
    }
}
