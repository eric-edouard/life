import Foundation
import LifeActions
import LifeTransport
import LifeWire
import MacLink
import Observation

/// Keychain-backed logins, payment cards, computer password, and host backup custody for this device.
@MainActor @Observable
final class VaultStore {
    /// Logins saved in this phone's Keychain (Vault 3b), and the one typed login waiting on his Save.
    @ObservationIgnored let savedLogins = SavedLogins()
    /// Payment cards in the same Keychain, behind the same Face ID.
    #if DEBUG
        @ObservationIgnored let savedCards = E2E.savedCards() ?? SavedCards()
    #else
        @ObservationIgnored let savedCards = SavedCards()
    #endif
    /// Imports, or a typed card, that saved something since launch: a page that lists or counts them reads them again.
    var additions = 0 { didSet { revision += 1 } }
    var revision = 0
    /// The paired computer's password, kept for "Run once" behind Face ID.
    #if DEBUG
        @ObservationIgnored let macPassword = E2E.macPassword() ?? MacPassword()
    #else
        @ObservationIgnored let macPassword = MacPassword()
    #endif

    /// Display only. Never cache credentials, accounts or authorization.
    struct Status: Equatable, Sendable {
        let logins: Int?
        let cards: Int?
        let biometry: PhoneBiometry
        let computer: String?
        let password: Bool?

        @concurrent nonisolated static func read(
            logins: SavedLogins, cards: SavedCards, password: MacPassword, computer: String?
        ) async -> Status {
            let kept: Bool? = if let computer { await password.readPresence(for: computer) } else { false }
            return Status(
                logins: logins.available()?.count, cards: cards.available()?.count,
                biometry: .current, computer: computer, password: kept)
        }
    }

    private(set) var status: Status?
    @ObservationIgnored private var readNumber = 0

    func refreshStatus() async {
        readNumber += 1
        let number = readNumber
        let computer = life?.pairedComputer
        let next = await Status.read(
            logins: savedLogins, cards: savedCards, password: macPassword, computer: computer)
        guard number == readNumber, life?.pairedComputer == computer else { return }
        if status != next { status = next }
    }

    func unlockStatus(_ settings: SettingsView?) -> UnlockState {
        guard let life, let status, status.computer == life.pairedComputer else { return .unknown }
        return life.unlock.displayState(
            settings, hasBiometry: status.biometry.available, isMissing: status.password == false)
    }

    @ObservationIgnored private weak var life: LifeStore?

    func bind(life: LifeStore) {
        self.life = life
    }

    /// The computer's backup and where it could go, nil on Mac Catalyst or when it can't be asked (`GET /backup`).
    func readHostBackup() async -> HostBackup? {
        guard let life, PhoneServices.canKeepBackupKey, life.whyOutOfReach == nil else { return nil }
        // Any refusal has one answer: the computer's own window does it.
        do { return try await life.api.readHostBackup() } catch { return nil }
    }

    /// Starts the computer's backup in `folder`, stores its key with read-back in Keychain, and confirms with the host.
    /// Fails closed on Catalyst, pairing changes, bad read-back, or host ack failures.
    func keepHostBackup(in folder: HostBackup.Folder) async -> HostBackupCustodyResult {
        guard let life else { return .failed("Not connected.") }
        if let why = life.whyOutOfReach { return .failed(why) }
        return await HostBackupCustody.startAndKeep(
            in: folder,
            deviceName: DestinationCopy.device,
            canKeepOnDevice: PhoneServices.canKeepBackupKey,
            currentGeneration: { [weak life] in life?.pairedLife?.generation },
            api: life.api,
            keepKey: { BackupKeys().keep($0, place: $1) })
    }

    /// Keeps the computer's recovery key in this person's iCloud Keychain, so nobody has to save one. Silent: the key
    /// then shows in Settings, and a failure is tried again the next time the app comes forward.
    func keepRecoveryKey() async {
        guard let life, PhoneServices.canKeepBackupKey, life.whyOutOfReach == nil else { return }
        await HostBackupCustody.keepRecoveryKey(
            place: "Your computer",
            currentGeneration: { [weak life] in life?.pairedLife?.generation },
            api: life.api,
            keepKey: { BackupKeys().keep($0, place: $1) })
    }

    /// Retries host confirmation for a key already saved locally on this iPhone.
    func confirmSavedBackupKey(keyId: String, generation: Int?) async -> HostBackupCustodyResult {
        guard let life else { return .failed("Not connected.") }
        if let why = life.whyOutOfReach {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason: "Your key is saved on this \(DestinationCopy.device), but \(why)")
        }
        return await HostBackupCustody.confirmSavedKey(
            keyId: keyId,
            expectedGeneration: generation,
            deviceName: DestinationCopy.device,
            canKeepOnDevice: PhoneServices.canKeepBackupKey,
            currentGeneration: { [weak life] in life?.pairedLife?.generation },
            api: life.api)
    }
}
