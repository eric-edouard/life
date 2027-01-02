import Foundation
import LifeTransport
import LifeWire
import MacLink

extension LifeStore {
    /// The computer's backup and where it could go, nil on Mac Catalyst or when it can't be asked (`GET /backup`).
    func readHostBackup() async -> HostBackup? {
        guard PhoneServices.canKeepBackupKey, whyOutOfReach == nil else { return nil }
        // Any refusal has one answer: the computer's own window does it.
        do { return try await api.readHostBackup() } catch { return nil }
    }

    /// Starts the computer's backup in `folder`, stores its key with read-back in Keychain, and confirms with the host.
    /// Fails closed on Catalyst, pairing changes, bad read-back, or host ack failures.
    func keepHostBackup(in folder: HostBackup.Folder) async -> HostBackupCustodyResult {
        if let why = whyOutOfReach { return .failed(why) }
        return await HostBackupCustody.startAndKeep(
            in: folder,
            deviceName: DestinationCopy.device,
            canKeepOnDevice: PhoneServices.canKeepBackupKey,
            currentGeneration: { self.pairedLife?.generation },
            api: api,
            keepKey: { BackupKeys().keep($0, place: $1) })
    }

    /// Keeps the computer's recovery key in this person's iCloud Keychain, so nobody has to save one. Silent: the key
    /// then shows in Settings, and a failure is tried again the next time the app comes forward.
    func keepRecoveryKey() async {
        guard PhoneServices.canKeepBackupKey, whyOutOfReach == nil else { return }
        await HostBackupCustody.keepRecoveryKey(
            place: "Your computer",
            currentGeneration: { self.pairedLife?.generation },
            api: api,
            keepKey: { BackupKeys().keep($0, place: $1) })
    }

    /// Retries host confirmation for a key already saved locally on this iPhone.
    func confirmSavedBackupKey(keyId: String, generation: Int?) async -> HostBackupCustodyResult {
        if let why = whyOutOfReach {
            return .savedLocallyNeedsConfirmation(
                keyId: keyId,
                reason: "Your key is saved on this \(DestinationCopy.device), but \(why)")
        }
        return await HostBackupCustody.confirmSavedKey(
            keyId: keyId,
            expectedGeneration: generation,
            deviceName: DestinationCopy.device,
            canKeepOnDevice: PhoneServices.canKeepBackupKey,
            currentGeneration: { self.pairedLife?.generation },
            api: api)
    }
}
